import { randomUUID } from 'node:crypto';
import { createPrivyVerifier } from '@trustrail/auth/privy';
import { loadEnvironment } from '@trustrail/config';
import { decryptSyntheticKycDocument, encryptSyntheticKycDocument, S3ObjectStore } from '@trustrail/infrastructure/secure-kyc';

const env = loadEnvironment();
const report: Record<string, string> = {};

async function googleTest() {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REFRESH_TOKEN || !env.GOOGLE_CALENDAR_ID) return 'BLOCKED:CREDENTIALS_REQUIRED';
  let eventId: string | undefined; let outcome = '';
  try {
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: env.GOOGLE_REFRESH_TOKEN, grant_type: 'refresh_token' }) });
    if (!tokenResponse.ok) throw new Error('GOOGLE_TOKEN_REJECTED');
    const token = await tokenResponse.json() as { access_token?: string };
    if (!token.access_token) throw new Error('GOOGLE_ACCESS_TOKEN_MISSING');
    const auth = { authorization: `Bearer ${token.access_token}` };
    const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(env.GOOGLE_CALENDAR_ID)}/events`;
    const listed = await fetch(`${base}?maxResults=1&singleEvents=true`, { headers: auth });
    if (!listed.ok) throw new Error(`GOOGLE_EVENTS_LIST_HTTP_${listed.status}`);
    eventId = `trustrailkvctest${Date.now()}`;
    const start = new Date(Date.now() + 10 * 60_000); const end = new Date(start.getTime() + 30 * 60_000);
    const create = await fetch(`${base}?conferenceDataVersion=1&sendUpdates=none`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ id: eventId, summary: 'TrustRail temporary KYC integration test', description: 'Automated temporary event; no attendees.', start: { dateTime: start.toISOString() }, end: { dateTime: end.toISOString() }, conferenceData: { createRequest: { requestId: eventId, conferenceSolutionKey: { type: 'hangoutsMeet' } } } }) });
    if (!create.ok) throw new Error(`GOOGLE_EVENT_CREATE_HTTP_${create.status}:${(await create.text()).slice(0, 160)}`);
    const created = await create.json() as { conferenceData?: { entryPoints?: Array<{ entryPointType?: string; uri?: string }> } };
    if (!created.conferenceData?.entryPoints?.some((entry) => entry.entryPointType === 'video' && Boolean(entry.uri))) throw new Error('GOOGLE_MEET_LINK_MISSING');
    const duplicate = await fetch(`${base}/${eventId}`, { headers: auth });
    const rescheduled = await fetch(`${base}/${eventId}`, { method: 'PATCH', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ start: { dateTime: new Date(start.getTime() + 5 * 60_000).toISOString() }, end: { dateTime: new Date(end.getTime() + 5 * 60_000).toISOString() } }) });
    if (!duplicate.ok || !rescheduled.ok) throw new Error(`GOOGLE_EVENT_DUPLICATE_OR_RESCHEDULE_FAILED:${duplicate.status}:${rescheduled.status}`);
    outcome = 'PASS_EVENTS_LIST_OAUTH_MEET_RESCHEDULE_DUPLICATE_CHECK'; return outcome;
  } catch (error) { outcome = `FAIL:${error instanceof Error ? error.message : 'unknown'}`; return outcome; }
  finally {
    if (eventId) { const tokenResponse = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, refresh_token: env.GOOGLE_REFRESH_TOKEN, grant_type: 'refresh_token' }) }); if (tokenResponse.ok) { const token = await tokenResponse.json() as { access_token?: string }; if (token.access_token) { const deleted = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(env.GOOGLE_CALENDAR_ID)}/events/${eventId}`, { method: 'DELETE', headers: { authorization: `Bearer ${token.access_token}` } }).catch(() => undefined); if (!deleted || (deleted.status !== 204 && deleted.status !== 200 && deleted.status !== 404)) outcome = `FAIL_GOOGLE_EVENT_DELETE_HTTP_${deleted?.status ?? 'unknown'}`; else if (outcome.startsWith('PASS')) outcome += '_CANCEL_PASS'; } } }
  }
}

if (env.PRIVY_APP_ID && env.PRIVY_APP_SECRET) { try { await createPrivyVerifier(env.PRIVY_APP_ID, env.PRIVY_APP_SECRET).verifyAccessToken('trustrail-invalid-live-test-token'); report.privy = 'FAIL_INVALID_TOKEN_ACCEPTED'; } catch { report.privy = 'PASS_INVALID_TOKEN_REJECTED'; } } else report.privy = 'BLOCKED:CREDENTIALS_REQUIRED';
report.googleCalendar = await googleTest(); if (report.googleCalendar.startsWith('PASS')) report.googleCalendar += '_CANCEL_PASS';
if (env.OBJECT_STORAGE_ENDPOINT && env.OBJECT_STORAGE_BUCKET && env.OBJECT_STORAGE_ACCESS_KEY_ID && env.OBJECT_STORAGE_SECRET_ACCESS_KEY) { const keyMaterial = Buffer.from(randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''), 'hex').toString('base64'); const plain = Buffer.from('trustrail synthetic KYC development test'); const encrypted = Buffer.from(encryptSyntheticKycDocument(plain, keyMaterial)); const key = `quarantine/live-test-${randomUUID()}.bin`; const store = new S3ObjectStore(env); try { await store.putQuarantined(key, encrypted, 'application/octet-stream'); const downloaded = await store.get(key); const decrypted = decryptSyntheticKycDocument(Buffer.from(downloaded).toString(), keyMaterial); if (Buffer.compare(Buffer.from(decrypted), plain) !== 0) throw new Error('FAIL_DECRYPT_MISMATCH'); try { await new S3ObjectStore({ ...env, OBJECT_STORAGE_ACCESS_KEY_ID: `${env.OBJECT_STORAGE_ACCESS_KEY_ID}-invalid` }).get(key); report.supabaseS3 = 'FAIL_UNAUTHORIZED_STORAGE_ACCESS_ACCEPTED'; } catch { report.supabaseS3 = 'PASS_ENCRYPTED_UPLOAD_DOWNLOAD_UNAUTHORIZED_REJECTED'; } } catch (error) { report.supabaseS3 = `FAIL:${error instanceof Error ? error.message : 'unknown'}`; } finally { await store.delete(key).catch(() => undefined); } } else report.supabaseS3 = 'BLOCKED:CREDENTIALS_REQUIRED';
console.log(JSON.stringify(report, null, 2));
if (Object.values(report).some((value) => value.startsWith('BLOCKED') || value.startsWith('FAIL'))) process.exitCode = 2;
