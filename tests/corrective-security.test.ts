import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { encodeIntentCalldata } from '../packages/chain/src/transaction-intent-worker';
import { prepareFeeGovernance } from '../packages/chain/src/fee-governance';
import { canonicalDisputeDigest, disputeResolutionDigest, disputeResolutionState, disputeSettlementState } from '../packages/db/src/repositories';
import { requireDistributedStepUp } from '../packages/operations/src/operations';

function totp(secret: string, now: number) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0; let buffer = 0; const bytes: number[] = [];
  for (const character of secret) { buffer = (buffer << 5) | alphabet.indexOf(character); bits += 5; if (bits >= 8) { bits -= 8; bytes.push((buffer >>> bits) & 0xff); } }
  const counter = Math.floor(now / 30_000); const input = Buffer.alloc(8); input.writeBigUInt64BE(BigInt(counter)); const digest = createHmac('sha1', Buffer.from(bytes)).update(input).digest(); const offset = digest[digest.length - 1] & 0x0f; const value = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3]; return String(value % 1_000_000).padStart(6, '0');
}

describe('corrective security controls', () => {
  it('requires explicit ABI arguments and encodes only allowlisted intent functions', () => {
    const orderId = `0x${'11'.repeat(32)}`;
    const encoded = encodeIntentCalldata('CANCEL_UNPAID', { functionName: 'cancelUnpaid', args: [orderId] });
    expect(encoded.data).toMatch(/^0x/);
    expect(() => encodeIntentCalldata('CANCEL_UNPAID', {})).toThrow('TX_INTENT_EXACT_ABI_ARGS_REQUIRED');
    expect(() => encodeIntentCalldata('CANCEL_UNPAID', { functionName: 'setTreasury', args: [] })).toThrow('TX_INTENT_FUNCTION_NOT_ALLOWED');
  });

  it('encodes deployed ABI participant and settlement flows with exact arguments', () => {
    const orderId = `0x${'11'.repeat(32)}`;
    const asset = `0x${'22'.repeat(20)}`;
    expect(encodeIntentCalldata('DEPOSIT', { functionName: 'deposit', args: [asset, '100'] }).data).toMatch(/^0x/);
    expect(encodeIntentCalldata('WITHDRAW', { functionName: 'withdraw', args: [asset, '100', `0x${'33'.repeat(20)}`] }).data).toMatch(/^0x/);
    expect(encodeIntentCalldata('MARK_PAYMENT_SENT', { functionName: 'markPaymentSent', args: [orderId, '1'] }).data).toMatch(/^0x/);
    expect(encodeIntentCalldata('CANCEL_UNPAID', { functionName: 'cancelUnpaid', args: [orderId] }).data).toMatch(/^0x/);
    expect(encodeIntentCalldata('DISPUTE_RELEASE', { functionName: 'resolveDispute', args: [orderId, true, `0x${'44'.repeat(32)}`, `0x${'55'.repeat(32)}`, '0', [`0x${'66'.repeat(65)}`, `0x${'77'.repeat(65)}`]] }).data).toMatch(/^0x/);
  });

  it('binds dispute decisions to case, order, version, decision and order version', () => {
    const first = canonicalDisputeDigest('case-1', 'order-1', 2, true, 9);
    expect(first).toMatch(/^0x[0-9a-f]{64}$/);
    expect(canonicalDisputeDigest('case-1', 'order-1', 2, true, 9)).toBe(first);
    expect(canonicalDisputeDigest('case-1', 'order-1', 2, false, 9)).not.toBe(first);
    expect(canonicalDisputeDigest('case-1', 'order-1', 3, true, 9)).not.toBe(first);
  });

  it('reconciles the deployed DisputeResolved field name', () => {
    expect(disputeResolutionState({ releasedToBuyer: true })).toBe('RELEASED');
    expect(disputeResolutionState({ releasedToBuyer: false })).toBe('REFUNDED');
    expect(disputeResolutionState({ releaseToBuyer: true })).toBe('REFUNDED');
  });

  it('only creates dispute settlement intents from finalized DISPUTED orders', () => {
    expect(disputeSettlementState('DISPUTED', true)).toBe('RELEASE_PENDING');
    expect(disputeSettlementState('DISPUTED', false)).toBe('REFUND_PENDING');
    expect(() => disputeSettlementState('PAYMENT_MARKED', true)).toThrow('DISPUTE_REQUIRES_FINALIZED_DISPUTED_STATE');
  });

  it('matches the Solidity DisputeResolution EIP-712 digest', async () => {
    const { Wallet, recoverAddress } = await import('ethers');
    const wallet = new Wallet(`0x${'11'.repeat(32)}`);
    const input = { orderId: `0x${'22'.repeat(32)}`, releaseToBuyer: true, caseId: `0x${'33'.repeat(32)}`, evidenceCommitment: `0x${'44'.repeat(32)}`, nonce: 7 };
    const domain = { name: 'TrustRail', version: '1', chainId: 11155111, verifyingContract: `0x${'55'.repeat(20)}` };
    const types = { DisputeResolution: [{ name: 'orderId', type: 'bytes32' }, { name: 'releaseToBuyer', type: 'bool' }, { name: 'caseId', type: 'bytes32' }, { name: 'evidenceCommitment', type: 'bytes32' }, { name: 'nonce', type: 'uint256' }] };
    const signature = await wallet.signTypedData(domain, types, input);
    const digest = disputeResolutionDigest(input, 11155111, domain.verifyingContract);
    expect(recoverAddress(digest, signature)).toBe(wallet.address);
    expect(disputeResolutionDigest({ ...input, nonce: 8 }, 11155111, domain.verifyingContract)).not.toBe(digest);
  });

  it('fails closed when distributed MFA storage is unavailable', async () => {
    await expect(requireDistributedStepUp(true, '000000', 'JBSWY3DPEHPK3PXP', 'admin-1', null, 0)).rejects.toThrow('STEP_UP_DISTRIBUTED_STORE_REQUIRED');
  });

  it('prepares fee governance calldata without broadcasting', () => {
    const prepared = prepareFeeGovernance(20, { CHAIN_ID: 11155111, SEPOLIA_PROXY: `0x${'22'.repeat(20)}`, SEPOLIA_TIMELOCK: `0x${'33'.repeat(20)}`, EXPECTED_TIMELOCK_DELAY_SECONDS: 172800, EXPECTED_MAX_FEE_BPS: 200 });
    expect(prepared.data).toMatch(/^0x/);
    expect(prepared.delaySeconds).toBe(172800);
    expect(prepared.broadcast).toBe('DISABLED');
    expect(() => prepareFeeGovernance(201, { CHAIN_ID: 11155111, SEPOLIA_PROXY: `0x${'22'.repeat(20)}`, SEPOLIA_TIMELOCK: `0x${'33'.repeat(20)}`, EXPECTED_TIMELOCK_DELAY_SECONDS: 172800, EXPECTED_MAX_FEE_BPS: 200 })).toThrow('FEE_RATE_OUT_OF_BOUNDS');
  });

  it('binds repeated fee rates to distinct proposal salts and operation IDs', () => {
    const env = { CHAIN_ID: 11155111, SEPOLIA_PROXY: `0x${'22'.repeat(20)}`, SEPOLIA_TIMELOCK: `0x${'33'.repeat(20)}`, EXPECTED_TIMELOCK_DELAY_SECONDS: 172800, EXPECTED_MAX_FEE_BPS: 200 };
    const first = prepareFeeGovernance(20, env, '00000000-0000-4000-8000-000000000001');
    const second = prepareFeeGovernance(20, env, '00000000-0000-4000-8000-000000000002');
    expect(first.salt).not.toBe(second.salt);
    expect(first.operationId).not.toBe(second.operationId);
  });

  it('enforces distributed MFA attempt and replay keys through the store contract', async () => {
    const values = new Map<string, string>(); const calls: string[] = [];
    const store = {
      async incr(key: string) { calls.push(`incr:${key}`); const next = Number(values.get(key) ?? '0') + 1; values.set(key, String(next)); return next; },
      async expire(key: string) { calls.push(`expire:${key}`); },
      async set(key: string, value: string) { calls.push(`set:${key}`); if (values.has(key)) return null; values.set(key, value); return 'OK' as const; }
    };
    await expect(requireDistributedStepUp(true, '000000', 'JBSWY3DPEHPK3PXP', 'admin-1', store, 0)).rejects.toThrow('STEP_UP_INVALID');
    expect(calls.some((call) => call.startsWith('incr:trustrail:mfa:attempts:'))).toBe(true);
    expect(calls.some((call) => call.startsWith('expire:trustrail:mfa:attempts:'))).toBe(true);
  });

  it('accepts one distributed TOTP and rejects its replay and rate limit', async () => {
    const values = new Map<string, string>(); const store = {
      async incr(key: string) { const next = Number(values.get(key) ?? '0') + 1; values.set(key, String(next)); return next; },
      async expire() {},
      async set(key: string, value: string) { if (values.has(key)) return null; values.set(key, value); return 'OK' as const; }
    };
    const now = 1_700_000_000_000; const code = totp('JBSWY3DPEHPK3PXP', now);
    await requireDistributedStepUp(true, code, 'JBSWY3DPEHPK3PXP', 'admin-2', store, now);
    await expect(requireDistributedStepUp(true, code, 'JBSWY3DPEHPK3PXP', 'admin-2', store, now)).rejects.toThrow('STEP_UP_REPLAYED');
    for (let i = 0; i < 4; i += 1) await expect(requireDistributedStepUp(true, '000000', 'JBSWY3DPEHPK3PXP', `admin-rate-${i}`, store, now)).rejects.toThrow('STEP_UP_INVALID');
    const rateStore = { ...store, async incr(key: string) { values.set(key, '6'); return 6; } };
    await expect(requireDistributedStepUp(true, code, 'JBSWY3DPEHPK3PXP', 'admin-rate-limit', rateStore, now)).rejects.toThrow('STEP_UP_RATE_LIMITED');
  });
});
