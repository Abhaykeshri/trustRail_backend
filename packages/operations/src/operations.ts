import { createHmac, timingSafeEqual } from 'node:crypto';

export type DisputeDecision = { caseId: string; version: number; releaseToBuyer: boolean; approverId: string; signatureRef: string };
export class DualApproval { private approvals = new Map<string, Map<string, DisputeDecision>>(); add(decision: DisputeDecision) { const current = this.approvals.get(`${decision.caseId}:${decision.version}`) ?? new Map(); if (current.has(decision.approverId)) throw new Error('DUPLICATE_APPROVAL'); current.set(decision.approverId, decision); this.approvals.set(`${decision.caseId}:${decision.version}`, current); return current.size; } canResolve(caseId: string, version: number) { return (this.approvals.get(`${caseId}:${version}`)?.size ?? 0) >= 2; } resolve(caseId: string, version: number) { const approvals = this.approvals.get(`${caseId}:${version}`); if (!approvals || approvals.size < 2) throw new Error('DUAL_APPROVAL_REQUIRED'); const values = [...approvals.values()]; if (values[0].releaseToBuyer !== values[1].releaseToBuyer) throw new Error('CONFLICTING_APPROVALS'); return values[0].releaseToBuyer; } }
function base32Decode(value: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const normalized = value.replace(/=+$/, '').toUpperCase();
  let bits = 0; let buffer = 0; const output: number[] = [];
  for (const character of normalized) {
    const index = alphabet.indexOf(character); if (index < 0) throw new Error('STEP_UP_SECRET_INVALID');
    buffer = (buffer << 5) | index; bits += 5;
    if (bits >= 8) { bits -= 8; output.push((buffer >>> bits) & 0xff); }
  }
  return Buffer.from(output);
}

export function verifyTotp(code: string, secret: string, now = Date.now()) {
  if (!/^\d{6}$/.test(code) || !secret) return false;
  const key = base32Decode(secret); const counter = Math.floor(now / 30_000);
  for (const offset of [-1, 0, 1]) {
    if (counter + offset < 0) continue;
    const counterBuffer = Buffer.alloc(8); counterBuffer.writeBigUInt64BE(BigInt(counter + offset));
    const digest = createHmac('sha1', key).update(counterBuffer).digest(); const index = digest[digest.length - 1] & 0x0f;
    const value = ((digest[index] & 0x7f) << 24) | (digest[index + 1] << 16) | (digest[index + 2] << 8) | digest[index + 3];
    const expected = String(value % 1_000_000).padStart(6, '0');
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(code))) return true;
  }
  return false;
}

const stepUpAttempts = new Map<string, { counter: number; failures: number; used: Set<string> }>();
export function requireStepUp(provided: boolean, code?: string, secret?: string, actorKey = 'default', now = Date.now()) {
  if (!provided) throw new Error('STEP_UP_REQUIRED');
  if (!secret) throw new Error('STEP_UP_NOT_CONFIGURED');
  const counter = Math.floor(now / 30_000); const state = stepUpAttempts.get(actorKey);
  const current = state && state.counter === counter ? state : { counter, failures: 0, used: new Set<string>() };
  stepUpAttempts.set(actorKey, current);
  if (current.failures >= 5) throw new Error('STEP_UP_RATE_LIMITED');
  if (!code || !verifyTotp(code, secret, now)) { current.failures += 1; throw new Error('STEP_UP_INVALID'); }
  if (current.used.has(code)) throw new Error('STEP_UP_REPLAYED');
  current.used.add(code);
}
export type DistributedMfaStore = {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  set(key: string, value: string, mode: 'NX', expiry: 'EX', seconds: number): Promise<'OK' | null>;
};
export async function requireDistributedStepUp(provided: boolean, code: string | undefined, secret: string | undefined, actorKey: string, store: DistributedMfaStore | null, now = Date.now()) {
  if (!store) throw new Error('STEP_UP_DISTRIBUTED_STORE_REQUIRED');
  if (!provided) throw new Error('STEP_UP_REQUIRED');
  if (!secret) throw new Error('STEP_UP_NOT_CONFIGURED');
  const counter = Math.floor(now / 30_000);
  const attemptsKey = `trustrail:mfa:attempts:${actorKey}:${counter}`;
  const attempts = await store.incr(attemptsKey);
  if (attempts === 1) await store.expire(attemptsKey, 90);
  if (attempts > 5) throw new Error('STEP_UP_RATE_LIMITED');
  if (!code || !verifyTotp(code, secret, now)) throw new Error('STEP_UP_INVALID');
  const replayKey = `trustrail:mfa:used:${actorKey}:${counter}:${code}`;
  const accepted = await store.set(replayKey, '1', 'NX', 'EX', 90);
  if (accepted !== 'OK') throw new Error('STEP_UP_REPLAYED');
}
export function safeNotificationBody(body: string) { return body.replace(/https?:\/\/\S+/gi, '[link removed]').slice(0, 500); }
