import type { Environment } from '@trustrail/config';

/** Privy's documented server-side session operation. Listing individual active
 * sessions is not exposed by the documented API; revoke-all is supported. */
export async function revokePrivySessions(subject: string, env: Pick<Environment, 'PRIVY_APP_ID' | 'PRIVY_APP_SECRET'> = process.env as any) {
  if (!/^did:privy:[A-Za-z0-9]+$/.test(subject)) throw new Error('PRIVY_SUBJECT_INVALID');
  if (!env.PRIVY_APP_ID || !env.PRIVY_APP_SECRET) throw new Error('PRIVY_CREDENTIALS_REQUIRED');
  const basic = Buffer.from(`${env.PRIVY_APP_ID}:${env.PRIVY_APP_SECRET}`).toString('base64');
  const response = await fetch(`https://api.privy.io/v1/users/${encodeURIComponent(subject)}/sessions/revoke`, {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'privy-app-id': env.PRIVY_APP_ID }
  });
  if (!response.ok) throw new Error('PRIVY_SESSION_REVOKE_FAILED');
  return { success: true };
}
