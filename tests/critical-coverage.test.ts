import { describe, expect, it } from 'vitest';
import { authorize, assertObjectOwner, fingerprint } from '../packages/identity/src/identity';
import { createRevision, transitionKyc, validateEvidence } from '../packages/identity/src/kyc';
import { deterministicMeetingId } from '../packages/identity/src/calendar';
import { feeRaw, fiatMinorUnits } from '../packages/marketplace/src/economics';
import { expireIfDue, markPaid, moveOrder, newOrder } from '../packages/marketplace/src/order-lifecycle';
import { quoteHash } from '../packages/marketplace/src/quote';
import { findReorgPoint, isContinuation } from '../packages/chain/src/indexer';
import { deadLetter, retryDelay } from '../packages/events/src/outbox';
import { appendMessage, sanitizeMessage } from '../packages/messaging/src/messaging';
import { DualApproval, requireStepUp, safeNotificationBody, verifyTotp } from '../packages/operations/src/operations';
import { MemoryCalendarProvider, MemoryObjectStore, MemoryRedis } from '../packages/infrastructure/src/adapters';

const user = { userId: 'u1', subject: 's', role: 'USER' as const, status: 'APPROVED' as const, authVersion: 1 };
const order = () => newOrder({ id: 'o', buyerId: 'b', sellerId: 's', netRaw: 100n, feeBps: 20n, deadline: 10 });

describe('critical branch and security coverage', () => {
  it('covers authorization, ownership, and fingerprints', () => {
    expect(() => authorize(null, ['USER'])).toThrow('UNAUTHENTICATED');
    expect(() => authorize({ ...user, status: 'PENDING' }, ['USER'], true)).toThrow('KYC_APPROVAL_REQUIRED');
    expect(() => assertObjectOwner(user, 'other')).toThrow('FORBIDDEN');
    expect(() => fingerprint('x', '')).toThrow('PII_FINGERPRINT_KEY_REQUIRED');
    expect(() => authorize({ ...user, role: 'ADMIN' }, ['ADMIN'])).not.toThrow();
    expect(() => assertObjectOwner({ ...user, role: 'ADMIN' }, 'other')).not.toThrow();
  });
  it('covers KYC transition and evidence validation branches', () => {
    const draft = createRevision(undefined, 'enc', []);
    expect(() => transitionKyc(draft, 'APPROVED', 'r')).toThrow('INVALID_KYC_TRANSITION');
    expect(() => transitionKyc(draft, 'SUBMITTED')).not.toThrow();
    expect(() => transitionKyc({ ...draft, status: 'VIDEO_REVIEW' }, 'REJECTED')).toThrow('HUMAN_REVIEWER_REQUIRED');
    expect(() => validateEvidence({ mimeType: 'image/jpeg', sizeBytes: 0, sha256: '0'.repeat(64), objectKey: 'quarantine/x' })).toThrow('EVIDENCE_SIZE_INVALID');
    expect(() => validateEvidence({ mimeType: 'image/jpeg', sizeBytes: 1, sha256: 'bad', objectKey: 'quarantine/x' })).toThrow('EVIDENCE_HASH_INVALID');
    expect(() => validateEvidence({ mimeType: 'image/jpeg', sizeBytes: 1, sha256: '0'.repeat(64), objectKey: 'x' })).toThrow('EVIDENCE_MUST_BE_QUARANTINED');
    expect(deterministicMeetingId('c', 1, '2026-12-26T10:00:00Z')).toContain('trustrail-c-1-20261226');
  });
  it('covers economics, order concurrency guards, and expiry', () => {
    expect(() => feeRaw(-1n, 1n)).toThrow();
    expect(() => fiatMinorUnits(1n, -1n, 1n)).toThrow();
    expect(() => moveOrder(order(), 'LOCKED', 99)).toThrow('STALE_ORDER_VERSION');
    expect(() => moveOrder(order(), 'LOCKED', 1, 'other')).toThrow('FORBIDDEN');
    const locked = moveOrder(order(), 'LOCKED', 1);
    expect(expireIfDue(locked, 10).state).toBe('EXPIRED');
    expect(expireIfDue(order(), 1).state).toBe('PENDING');
    expect(() => markPaid(locked, 'b', 'e', 2)).not.toThrow();
  });
  it('hashes a quote only with a verifying contract', () => {
    const q = { orderId: `0x${'11'.repeat(32)}`, buyer: '0x0000000000000000000000000000000000000001', seller: '0x0000000000000000000000000000000000000002', asset: '0x0000000000000000000000000000000000000003', netRaw: 1n, feeBps: 20n, fiatMinorUnits: 1n, fiatCurrency: '0x494e52', priceNumerator: 1n, priceDenominator: 1n, listingRevision: 1n, offerId: `0x${'22'.repeat(32)}`, offerVersion: 1n, nonce: 1n, validUntil: 1n } as const;
    expect(quoteHash(q, 11155111, '0x0000000000000000000000000000000000000004')).toMatch(/^0x/);
  });
  it('covers reorg absence and outbox retry/dead-letter behavior', () => {
    expect(isContinuation({ blockNumber: 1n, blockHash: '0x1', parentHash: '0x' }, { blockNumber: 3n, blockHash: '0x', parentHash: '0x1', transactionHash: '0x', logIndex: 0, eventName: 'Deposit', payload: {} })).toBe(false);
    expect(findReorgPoint([{ blockNumber: 1n, blockHash: '0x1', parentHash: '0x' }], new Map())).toBeUndefined();
    expect(retryDelay(20, 10, 100)).toBe(100);
    const e = { eventId: 'e', type: 'x', aggregateId: 'a', payload: {}, attempts: 1, nextRunAt: 0, status: 'PENDING' as const };
    expect(deadLetter(e, 8).attempts).toBe(2);
    expect(deadLetter({ ...e, attempts: 8 }, 8).status).toBe('DEAD');
  });
  it('covers messaging, operations, and provider failure paths', async () => {
    expect(() => sanitizeMessage('   ')).toThrow('MESSAGE_INVALID');
    expect(() => sanitizeMessage('x'.repeat(4001))).toThrow('MESSAGE_INVALID');
    expect(appendMessage(0n, { threadId: 't', senderId: 'u', clientMessageId: 'c', createdAt: '', body: ' ok ' }).body).toBe('ok');
    expect(() => requireStepUp(false)).toThrow('STEP_UP_REQUIRED');
    expect(() => requireStepUp(true, '000000', 'JBSWY3DPEHPK3PXP')).toThrow('STEP_UP_INVALID');
    expect(verifyTotp('000000', 'JBSWY3DPEHPK3PXP', 0)).toBe(false);
    expect(safeNotificationBody('see https://example.com now')).toContain('[link removed]');
    const approvals = new DualApproval();
    approvals.add({ caseId: 'c', version: 1, releaseToBuyer: true, approverId: 'a', signatureRef: 's' });
    expect(() => approvals.add({ caseId: 'c', version: 1, releaseToBuyer: true, approverId: 'a', signatureRef: 's' })).toThrow('DUPLICATE_APPROVAL');
    approvals.add({ caseId: 'c', version: 1, releaseToBuyer: false, approverId: 'b', signatureRef: 's' });
    expect(() => approvals.resolve('c', 1)).toThrow('CONFLICTING_APPROVALS');
    const redis = new MemoryRedis(); await redis.set('x', '1', 1); expect(await redis.incr('y')).toBe(1);
    const cal = new MemoryCalendarProvider(); await cal.insertMeeting({ eventId: 'e', start: '', end: '', attendeeEmail: '', reviewerEmail: '' }); await cal.cancelMeeting('e');
    const store = new MemoryObjectStore(); expect(() => store.putQuarantined('bad', new Uint8Array())).toThrow('QUARANTINE_PREFIX_REQUIRED'); expect(() => store.promote('quarantine/missing')).toThrow('OBJECT_NOT_FOUND');
  });
});
