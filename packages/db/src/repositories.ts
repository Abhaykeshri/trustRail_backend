import { and, desc, eq, ne, sql, or, inArray, lt, gt } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { Contract, Interface, JsonRpcProvider, keccak256, recoverAddress, toUtf8Bytes, TypedDataEncoder } from 'ethers';
import { auditEvents, cases, caseApprovals, chainCheckpoints, chainEvents, evidenceFiles, feeProposals, inbox, idempotencyKeys, kycCases, kycRevisions, ledgerEntries, listings, messages, negotiations, notifications, offers, orders, outbox, txIntents, users, wallets } from './schema';

type Database = { select: any; insert: any; update: any; delete: any; execute: any; transaction: any };
async function appendOutbox(db: Database, eventType: string, aggregateId: string | null, aggregateVersion: number | null, payload: Record<string, unknown>) {
  await db.insert(outbox).values({ aggregateId, aggregateVersion, eventType, payload });
}
export function publicTransactionIntent(intent: any) {
  return {
    id: intent?.id,
    action: intent?.action,
    orderId: intent?.orderId ?? intent?.order_id ?? null,
    status: intent?.status,
    txHashes: Array.isArray(intent?.txHashes) ? intent.txHashes.filter((value: unknown): value is string => typeof value === 'string') :
      (Array.isArray(intent?.tx_hashes) ? intent.tx_hashes.filter((value: unknown): value is string => typeof value === 'string') : []),
    nonce: intent?.nonce ?? null,
    attempts: intent?.attempts ?? 0,
    createdAt: intent?.createdAt ?? intent?.created_at ?? null,
    updatedAt: intent?.updatedAt ?? intent?.updated_at ?? null
  };
}
function admissionPayload(wallet: any, approved: boolean, source: string, approvalKey: string, caseId: string | null = null, revision: number | null = null) {
  return { execution: 'ADMISSION_ROLE', functionName: 'setAdmission', args: [wallet.address, approved], walletAddress: wallet.address, chainId: wallet.chainId, approved, approvalKey, approvedKycCaseId: caseId, approvedRevision: revision, source };
}
export function admissionIntentDedupeKey(walletAddress: string, approved: boolean, approvalKey: string) {
  return createHash('sha256').update(['SET_ADMISSION', walletAddress.toLowerCase(), String(approved), approvalKey].join('|')).digest('hex');
}
async function queueAdmissionUpdates(tx: Database, userId: string, actorId: string | null, approved: boolean, source: string, approvalKey: string, caseId: string | null = null, revision: number | null = null) {
  const userWallets = await tx.select().from(wallets).where(and(eq(wallets.userId, userId), eq(wallets.chainId, 11155111)));
  for (const wallet of userWallets) {
    const payload = admissionPayload(wallet, approved, source, approvalKey, caseId, revision);
    const dedupeKey = admissionIntentDedupeKey(wallet.address, approved, approvalKey);
    const payloadHash = `0x${createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
    const intent = await tx.insert(txIntents).values({ actorId, action: 'SET_ADMISSION', payloadHash, payload, dedupeKey, signerRef: 'ADMISSION_ROLE', status: 'PENDING', txHashes: [] }).onConflictDoNothing({ target: txIntents.dedupeKey }).returning();
    if (intent[0]) await appendOutbox(tx, 'AdmissionUpdateRequested', wallet.id, revision ?? 0, { intentId: intent[0].id, walletId: wallet.id, wallet: wallet.address, approved, source, caseId, approvalKey });
  }
}
export function canonicalDisputeDigest(caseId: string, orderId: string, decisionVersion: number, releaseToBuyer: boolean, orderStateVersion: number) {
  return keccak256(toUtf8Bytes(['trustrail-dispute-v1', caseId, orderId, String(decisionVersion), releaseToBuyer ? 'release' : 'refund', String(orderStateVersion)].join('|')));
}
export const DISPUTE_RESOLUTION_TYPES = { DisputeResolution: [
  { name: 'orderId', type: 'bytes32' }, { name: 'releaseToBuyer', type: 'bool' }, { name: 'caseId', type: 'bytes32' },
  { name: 'evidenceCommitment', type: 'bytes32' }, { name: 'nonce', type: 'uint256' }
] };
export function disputeResolutionDigest(input: { orderId: string; releaseToBuyer: boolean; caseId: string; evidenceCommitment: string; nonce: string | number | bigint }, chainId: number, verifyingContract: string) {
  return TypedDataEncoder.hash({ name: 'TrustRail', version: '1', chainId, verifyingContract }, DISPUTE_RESOLUTION_TYPES, input);
}
function disputeSigner(input: { orderId: string; releaseToBuyer: boolean; caseId: string; evidenceCommitment: string; nonce: string | number | bigint }, chainId: number, verifyingContract: string, signature: string) {
  return recoverAddress(disputeResolutionDigest(input, chainId, verifyingContract), signature);
}
async function assertDisputeRole(walletAddresses: string[]) {
  const rpcUrl = process.env.SEPOLIA_RPC_URL;
  const proxy = process.env.SEPOLIA_PROXY;
  if (!rpcUrl || !proxy) throw new Error('DISPUTE_AUTHORITY_PROVIDER_REQUIRED');
  const provider = new JsonRpcProvider(rpcUrl, 11155111, { staticNetwork: true });
  const contract = new Contract(proxy, ['function DISPUTE_ROLE() view returns (bytes32)', 'function hasRole(bytes32,address) view returns (bool)'], provider);
  const role = await contract.DISPUTE_ROLE();
  for (const wallet of walletAddresses) if (!await contract.hasRole(role, wallet)) throw new Error('DISPUTE_SIGNER_ROLE_NOT_GRANTED');
}
export function disputeResolutionState(payload: Record<string, unknown>) { return payload.releasedToBuyer === true ? 'RELEASED' : 'REFUNDED'; }
export function disputeSettlementState(orderState: string, releaseToBuyer: boolean) {
  if (orderState !== 'DISPUTED') throw new Error('DISPUTE_REQUIRES_FINALIZED_DISPUTED_STATE');
  return releaseToBuyer ? 'RELEASE_PENDING' : 'REFUND_PENDING';
}
export function replayCanonicalOrderState(events: Array<{ eventName: string; payload?: Record<string, unknown> }>) {
  let state = 'PENDING'; let dispute = false;
  for (const event of events) {
    if (event.eventName === 'OrderLocked') state = 'LOCKED';
    if (event.eventName === 'PaymentMarked') state = 'PAYMENT_MARKED';
    if (event.eventName === 'DisputeOpened') { state = 'DISPUTED'; dispute = true; }
    if (event.eventName === 'Released') { state = 'RELEASED'; dispute = false; }
    if (event.eventName === 'DisputeResolved') { state = disputeResolutionState(event.payload ?? {}); dispute = false; }
    if (event.eventName === 'OrderCancelled') { state = 'CANCELLED'; dispute = false; }
    if (event.eventName === 'OrderExpired') { state = 'EXPIRED'; dispute = false; }
  }
  return { state, dispute };
}
export function canonicalDisputeCaseStatus(events: Array<{ eventName: string }>, orphanedDisputeEvent = false) {
  const latest = [...events].reverse().find((event) => event.eventName === 'DisputeOpened' || event.eventName === 'DisputeResolved');
  if (latest?.eventName === 'DisputeResolved') return 'RESOLVED';
  if (latest?.eventName === 'DisputeOpened' || orphanedDisputeEvent) return 'OPEN';
  return null;
}
export function feeExecutionMatches(execution: Record<string, unknown>, fee: Record<string, unknown>, expectedProxy: string, requestedRate: number) {
  if (typeof execution.operationId !== 'string' || typeof execution.target !== 'string' || typeof execution.data !== 'string') return false;
  if (execution.target.toLowerCase() !== expectedProxy.toLowerCase() || requestedRate < 20 || requestedRate > 200) return false;
  try {
    const decoded = new Interface(['function setFeeBps(uint256)']).decodeFunctionData('setFeeBps', execution.data);
    return Number(decoded[0]) === requestedRate && Number(fee.newFeeBps ?? fee.feeBps) === requestedRate;
  } catch { return false; }
}
export class UserRepository {
  constructor(private readonly db: Database) {}
  async byPrivySubject(subject: string) { const rows = await this.db.select().from(users).where(eq(users.privySubject, subject)).limit(1); return rows[0] ?? null; }
  async create(subject: string, encryptedEmail: string | null = null) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(users).values({ privySubject: subject, encryptedEmail }).returning(); const user = rows[0]; await appendOutbox(tx, 'UserCreated', user.id, 1, { userId: user.id }); return user; }); }
  async ensurePrivyUser(subject: string, encryptedEmail: string | null = null) {
    const inserted = await this.db.insert(users).values({ privySubject: subject, encryptedEmail }).onConflictDoNothing().returning();
    if (inserted[0]) { await appendOutbox(this.db, 'UserCreated', inserted[0].id, 1, { userId: inserted[0].id }); return inserted[0]; }
    const existing = await this.byPrivySubject(subject);
    if (!existing) throw new Error('ACCOUNT_REGISTRATION_RACE');
    return existing;
  }
  async syncWallet(userId: string, chainId: number, address: string, providerWalletRef: string) {
    const normalized = address.toLowerCase();
    const existing = await this.db.select().from(wallets).where(and(eq(wallets.chainId, chainId), eq(wallets.address, normalized))).limit(1);
    if (existing[0] && existing[0].userId !== userId) throw new Error('WALLET_OWNERSHIP_CONFLICT');
    if (existing[0]) return existing[0];
    const inserted = await this.db.insert(wallets).values({ userId, chainId, address: normalized, providerWalletRef }).onConflictDoNothing().returning();
    if (inserted[0]) { await appendOutbox(this.db, 'WalletLinked', inserted[0].id, 1, { walletId: inserted[0].id, userId, chainId }); return inserted[0]; }
    const raced = await this.db.select().from(wallets).where(and(eq(wallets.chainId, chainId), eq(wallets.address, normalized))).limit(1);
    if (!raced[0] || raced[0].userId !== userId) throw new Error('WALLET_OWNERSHIP_CONFLICT');
    return raced[0];
  }
  async suspend(userId: string) { return this.setStatus(userId, 'SUSPENDED'); }
  async byId(userId: string) { const rows = await this.db.select().from(users).where(eq(users.id, userId)).limit(1); return rows[0] ?? null; }
  async list(limit = 100) { return this.db.select({ id: users.id, role: users.role, status: users.status, riskTier: users.riskTier, authVersion: users.authVersion, createdAt: users.createdAt }).from(users).orderBy(desc(users.createdAt)).limit(limit); }
  async setStatus(userId: string, status: string, actorId: string | null = null) { return this.db.transaction(async (tx: Database) => { const rows = await tx.update(users).set({ status, authVersion: sql`${users.authVersion} + 1`, updatedAt: new Date() }).where(eq(users.id, userId)).returning(); const user = rows[0] ?? null; if (user) { await appendOutbox(tx, 'UserStatusChanged', user.id, user.authVersion, { userId: user.id, status }); if (status !== 'APPROVED') await queueAdmissionUpdates(tx, userId, actorId, false, 'USER_STATUS_CHANGED', `status:${user.authVersion}`); } return user; }); }
  async bootstrapAdmin(userId: string, requestId: string) {
    return this.db.transaction(async (tx: Database) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('trustrail.admin.bootstrap.v1'))`);
      const existingAdmins = await tx.select({ id: users.id }).from(users).where(eq(users.role, 'ADMIN')).limit(1);
      const target = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
      if (!target[0]) throw new Error('USER_NOT_FOUND');
      if (existingAdmins.length && target[0].role !== 'ADMIN') throw new Error('ADMIN_BOOTSTRAP_ALREADY_USED');
      const changed = await tx.update(users).set({ role: 'ADMIN', status: 'APPROVED', authVersion: sql`${users.authVersion} + 1`, updatedAt: new Date() }).where(and(eq(users.id, userId), or(ne(users.role, 'ADMIN'), ne(users.status, 'APPROVED')))).returning();
      if (!changed[0]) {
        return { user: target[0], changed: false };
      }
      const user = changed[0];
      await appendOutbox(tx, 'AdminBootstrapped', user.id, user.authVersion, { userId: user.id, status: 'APPROVED', role: 'ADMIN' });
      await tx.insert(auditEvents).values({ actorId: null, action: 'ADMIN_BOOTSTRAP', target: user.id, reason: 'Explicit CLI bootstrap', requestId, metadata: { privySubject: user.privySubject, role: 'ADMIN', status: 'APPROVED' } });
      return { user, changed: true };
    });
  }
}
export class WalletRepository {
  constructor(private readonly db: Database) {}
  async owned(userId: string, walletId: string) { const rows = await this.db.select().from(wallets).where(and(eq(wallets.id, walletId), eq(wallets.userId, userId))).limit(1); return rows[0] ?? null; }
  async forUser(userId: string) { return this.db.select().from(wallets).where(eq(wallets.userId, userId)).orderBy(desc(wallets.createdAt)); }
}

export class KycRepository {
  constructor(private readonly db: Database) {}
  async activeCase(userId: string) { const rows = await this.db.select().from(kycCases).where(and(eq(kycCases.userId, userId), ne(kycCases.status, 'REJECTED'))).orderBy(desc(kycCases.updatedAt)).limit(1); return rows[0] ?? null; }
  async createCase(userId: string) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(kycCases).values({ userId, status: 'DRAFT', currentRevision: 0 }).returning(); const item = rows[0]; await appendOutbox(tx, 'KycCaseCreated', item.id, 0, { caseId: item.id, userId }); return item; }); }
  async latestRevision(caseId: string) { const rows = await this.db.select().from(kycRevisions).where(eq(kycRevisions.caseId, caseId)).orderBy(desc(kycRevisions.version)).limit(1); return rows[0] ?? null; }
  async createRevision(caseId: string, version: number, encryptedForm: string, evidenceIds: string[]) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(kycRevisions).values({ caseId, version, encryptedForm, selectedEvidenceIds: evidenceIds, status: 'DRAFT' }).returning(); await tx.update(kycCases).set({ currentRevision: version, status: 'DRAFT', updatedAt: new Date() }).where(eq(kycCases.id, caseId)); const item = rows[0]; await appendOutbox(tx, 'KycRevisionCreated', caseId, version, { caseId, revision: version, evidenceCount: evidenceIds.length }); return item; }); }
  async submit(caseId: string, version: number) { return this.db.transaction(async (tx: Database) => { const rows = await tx.update(kycRevisions).set({ status: 'SUBMITTED' }).where(and(eq(kycRevisions.caseId, caseId), eq(kycRevisions.version, version))).returning(); if (!rows[0]) throw new Error('KYC_REVISION_NOT_FOUND'); await tx.update(kycCases).set({ status: 'SUBMITTED', updatedAt: new Date() }).where(eq(kycCases.id, caseId)); await appendOutbox(tx, 'KycSubmitted', caseId, version, { caseId, revision: version }); return rows[0]; }); }
  async status(userId: string) { const current = await this.activeCase(userId); if (!current) return null; return { case: current, revision: await this.latestRevision(current.id) }; }
  async byId(id: string) { const rows = await this.db.select().from(kycCases).where(eq(kycCases.id, id)).limit(1); return rows[0] ?? null; }
  async scheduleMeeting(id: string, eventId: string, requestId: string, slot: Date, allowedStatuses = ['APPROVED']) { return this.db.transaction(async (tx: Database) => { const rows = await tx.update(kycCases).set({ meetingEventId: eventId, meetingRequestId: requestId, slot, updatedAt: new Date() }).where(and(eq(kycCases.id, id), inArray(kycCases.status, allowedStatuses))).returning(); if (!rows[0]) throw new Error('KYC_NOT_SCHEDULABLE_OR_NOT_FOUND'); await appendOutbox(tx, 'KycMeetingScheduled', id, rows[0].currentRevision, { caseId: id, eventId, requestId, slot: slot.toISOString() }); return rows[0]; }); }
  async review(id: string, expectedRevision: number, decision: 'APPROVED'|'REJECTED', reviewerId: string, reason: string) {
    return this.db.transaction(async (tx: Database) => {
      const currentRevision = await tx.select().from(kycRevisions).where(and(eq(kycRevisions.caseId, id), eq(kycRevisions.version, expectedRevision))).limit(1);
      if (decision === 'APPROVED') {
        const selected = Array.isArray(currentRevision[0]?.selectedEvidenceIds) ? currentRevision[0].selectedEvidenceIds as string[] : [];
        if (!selected.length) throw new Error('KYC_EVIDENCE_REQUIRED');
        const evidence = await tx.select().from(evidenceFiles).where(and(inArray(evidenceFiles.id, selected), ne(evidenceFiles.quarantineStatus, 'DELETED'), eq(evidenceFiles.kycRevisionId, currentRevision[0]?.id)));
        if (evidence.length !== selected.length) throw new Error('KYC_EVIDENCE_UNAVAILABLE');
      }
      const rows = await tx.update(kycCases).set({ status: decision, approvedRevision: decision === 'APPROVED' ? expectedRevision : null, reviewerId, decisionReason: reason, updatedAt: new Date() }).where(and(eq(kycCases.id, id), eq(kycCases.currentRevision, expectedRevision), inArray(kycCases.status, ['SUBMITTED','IN_REVIEW']))).returning();
      if (!rows[0]) throw new Error('STALE_OR_INVALID_KYC_REVIEW');
      await tx.update(users).set({ status: decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', authVersion: sql`${users.authVersion} + 1`, updatedAt: new Date() }).where(eq(users.id, rows[0].userId));
      await tx.insert(outbox).values({ aggregateId: rows[0].id, aggregateVersion: expectedRevision, eventType: 'KycReviewed', payload: { caseId: rows[0].id, userId: rows[0].userId, decision, revision: expectedRevision } });
      if (decision === 'APPROVED') {
        await queueAdmissionUpdates(tx, rows[0].userId, reviewerId, true, 'KYC_APPROVED', `kyc:${rows[0].id}:${expectedRevision}`, rows[0].id, expectedRevision);
      } else {
        await queueAdmissionUpdates(tx, rows[0].userId, reviewerId, false, 'KYC_REJECTED', `kyc:${rows[0].id}:${expectedRevision}`, rows[0].id, expectedRevision);
      }
      return rows[0];
    });
  }
}
export class EvidenceRepository {
  constructor(private readonly db: Database) {}
  async create(input: any) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(evidenceFiles).values(input).returning(); const item = rows[0]; await appendOutbox(tx, 'KycEvidenceUploaded', item.id, 1, { evidenceId: item.id, kycCaseId: input.kycCaseId ?? null, kycRevisionId: input.kycRevisionId ?? null }); return item; }); }
  async byId(id: string) { const rows = await this.db.select().from(evidenceFiles).where(eq(evidenceFiles.id, id)).limit(1); return rows[0] ?? null; }
  async expired(now = new Date()) { return this.db.select().from(evidenceFiles).where(and(lt(evidenceFiles.retentionDeadline, now), ne(evidenceFiles.quarantineStatus, 'DELETED'))); }
  async markDeleted(id: string) { return this.db.transaction(async (tx: Database) => { const rows = await tx.update(evidenceFiles).set({ quarantineStatus: 'DELETED' }).where(eq(evidenceFiles.id, id)).returning(); const item = rows[0] ?? null; if (item) await appendOutbox(tx, 'KycEvidenceDeleted', id, 1, { evidenceId: id }); return item; }); }
  async forSupportCase(supportCaseId: string) { return this.db.select().from(evidenceFiles).where(and(eq(evidenceFiles.supportCaseId, supportCaseId), ne(evidenceFiles.quarantineStatus, 'DELETED'))).orderBy(desc(evidenceFiles.createdAt)); }
}

export class ListingRepository {
  constructor(private readonly db: Database) {}
  async byId(id: string) { const rows = await this.db.select().from(listings).where(eq(listings.id, id)).limit(1); return rows[0] ?? null; }
  async active(asset?: string, fiatCurrency?: string) { const predicates = [eq(listings.status, 'ACTIVE')]; if (asset) predicates.push(eq(listings.asset, asset)); if (fiatCurrency) predicates.push(eq(listings.fiatCurrency, fiatCurrency)); return this.db.select().from(listings).where(and(...predicates)).orderBy(desc(listings.createdAt)); }
  async create(input: typeof listings.$inferInsert) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(listings).values(input).returning(); const item = rows[0]; await appendOutbox(tx, 'ListingCreated', item.id, item.revision, { listingId: item.id, sellerWalletId: item.sellerWalletId, asset: item.asset, fiatCurrency: item.fiatCurrency }); return item; }); }
  async updateOwned(id: string, sellerWalletId: string, revision: number, changes: Partial<typeof listings.$inferInsert>) { return this.db.transaction(async (tx: Database) => { const rows = await tx.update(listings).set({ ...changes, revision: sql`${listings.revision} + 1`, updatedAt: new Date() }).where(and(eq(listings.id, id), eq(listings.sellerWalletId, sellerWalletId), eq(listings.revision, revision))).returning(); if (!rows[0]) throw new Error('STALE_OR_UNAUTHORIZED_LISTING'); await appendOutbox(tx, 'ListingUpdated', id, rows[0].revision, { listingId: id, revision: rows[0].revision }); return rows[0]; }); }
  async reserve(id: string, amount: bigint, expectedRevision?: number) { if (amount <= BigInt(0)) throw new Error('INVALID_RESERVATION_AMOUNT'); return this.db.transaction(async (tx: Database) => { const predicates = [eq(listings.id, id), eq(listings.status, 'ACTIVE'), sql`${listings.remainingRaw} >= ${amount}`]; if (expectedRevision !== undefined) predicates.push(eq(listings.revision, expectedRevision)); const rows = await tx.update(listings).set({ remainingRaw: sql`${listings.remainingRaw} - ${amount}`, revision: sql`${listings.revision} + 1`, updatedAt: new Date() }).where(and(...predicates)).returning(); if (!rows[0]) throw new Error('LISTING_INVENTORY_UNAVAILABLE_OR_STALE'); await appendOutbox(tx, 'ListingReserved', id, rows[0].revision, { listingId: id, amountRaw: amount.toString(), revision: rows[0].revision }); return rows[0]; }); }
  async restore(id: string, amount: bigint, expectedRevision?: number) { if (amount <= BigInt(0)) throw new Error('INVALID_RESTORATION_AMOUNT'); return this.db.transaction(async (tx: Database) => { const predicates = [eq(listings.id, id)]; if (expectedRevision !== undefined) predicates.push(eq(listings.revision, expectedRevision)); const rows = await tx.update(listings).set({ remainingRaw: sql`${listings.remainingRaw} + ${amount}`, revision: sql`${listings.revision} + 1`, updatedAt: new Date() }).where(and(...predicates)).returning(); if (!rows[0]) throw new Error('LISTING_RESTORATION_STALE'); await appendOutbox(tx, 'ListingRestored', id, rows[0].revision, { listingId: id, amountRaw: amount.toString(), revision: rows[0].revision }); return rows[0]; }); }
  async undoRestore(id: string, amount: bigint) { if (amount <= 0n) throw new Error('INVALID_RESTORATION_REVERSAL'); const rows = await this.db.update(listings).set({ remainingRaw: sql`${listings.remainingRaw} - ${amount}`, revision: sql`${listings.revision} + 1`, updatedAt: new Date() }).where(and(eq(listings.id, id), sql`${listings.remainingRaw} >= ${amount}`)).returning(); if (!rows[0]) throw new Error('REORG_INVENTORY_RECONCILIATION_FAILED'); return rows[0]; }
}

export class MessageRepository {
  constructor(private readonly db: Database) {}
  async thread(threadId: string, limit = 50) { return this.db.select().from(messages).where(and(sql`(${messages.orderId}::text = ${threadId} OR ${messages.negotiationId}::text = ${threadId})`)).orderBy(desc(messages.sequence)).limit(limit); }
  async append(input: any) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(messages).values(input).returning(); const item = rows[0]; await appendOutbox(tx, 'ChatMessageCreated', item.id, item.sequence ?? 1, { messageId: item.id, orderId: input.orderId ?? null, negotiationId: input.negotiationId ?? null }); return item; }); }
}

export class NotificationRepository {
  constructor(private readonly db: Database) {}
  async forRecipient(recipientId: string, limit = 50) { return this.db.select().from(notifications).where(eq(notifications.recipientId, recipientId)).orderBy(desc(notifications.createdAt)).limit(limit); }
  async since(recipientId: string, since: Date | undefined, limit = 100) { const predicate = since ? and(eq(notifications.recipientId, recipientId), gt(notifications.createdAt, since)) : eq(notifications.recipientId, recipientId); return this.db.select().from(notifications).where(predicate).orderBy(notifications.createdAt).limit(limit); }
  async create(input: typeof notifications.$inferInsert) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(notifications).values(input).onConflictDoNothing().returning(); const item = rows[0] ?? null; if (item) await appendOutbox(tx, 'NotificationRequested', item.id, 1, { notificationId: item.id, recipientId: item.recipientId, sourceEventId: item.sourceEventId, sourceEventType: item.sourceEventType, safeBody: item.safeBody }); return item; }); }
  async markRead(id: string, recipientId: string) { return this.db.transaction(async (tx: Database) => { const rows = await tx.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, id), eq(notifications.recipientId, recipientId))).returning(); if (!rows[0]) throw new Error('NOTIFICATION_NOT_FOUND'); await appendOutbox(tx, 'NotificationRead', id, 1, { notificationId: id, recipientId }); return rows[0]; }); }
}

export class CaseRepository {
  constructor(private readonly db: Database) {}
  async create(input: typeof cases.$inferInsert) { const requestedDeadline = (input as typeof input & { escalationDeadline?: Date | null }).escalationDeadline; return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(cases).values({ ...input, escalationDeadline: requestedDeadline ?? new Date(Date.now() + 24 * 60 * 60 * 1000) }).returning(); const item = rows[0]; await appendOutbox(tx, 'SupportCaseCreated', item.id, item.decisionVersion, { caseId: item.id, orderId: item.orderId ?? null, category: item.category }); return item; }); }
  async byId(id: string) { const rows = await this.db.select().from(cases).where(eq(cases.id, id)).limit(1); return rows[0] ?? null; }
  async updateStatus(id: string, expectedVersion: number, status: string, reviewerId?: string, _reason?: string) { if (!['IN_REVIEW', 'REJECTED'].includes(status)) throw new Error('CASE_REVIEW_STATUS_INVALID'); return this.db.transaction(async (tx: Database) => { const rows = await tx.update(cases).set({ status, assignedReviewerId: reviewerId, decisionVersion: sql`${cases.decisionVersion} + 1` }).where(and(eq(cases.id, id), eq(cases.decisionVersion, expectedVersion), inArray(cases.status, ['OPEN', 'ESCALATED', 'IN_REVIEW']))).returning(); if (!rows[0]) throw new Error('STALE_CASE_VERSION'); await appendOutbox(tx, 'SupportCaseStatusChanged', id, rows[0].decisionVersion, { caseId: id, status, reviewerId: reviewerId ?? null }); return rows[0]; }); }
  async approvals(id: string, version: number) { return this.db.select().from(caseApprovals).where(and(eq(caseApprovals.caseId, id), eq(caseApprovals.decisionVersion, version))); }
  async addApproval(input: typeof caseApprovals.$inferInsert) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(caseApprovals).values(input).returning(); const item = rows[0]; await appendOutbox(tx, 'DisputeApprovalRecorded', input.caseId, input.decisionVersion, { caseId: input.caseId, decisionVersion: input.decisionVersion, approverId: input.approverId }); return item; }); }
  async advanceEscalations(now = new Date()) {
    return this.db.transaction(async (tx: Database) => {
      const first = await tx.update(cases).set({ status: 'ESCALATED', escalationDeadline: new Date(now.getTime() + 24 * 60 * 60 * 1000) }).where(and(eq(cases.status, 'OPEN'), sql`${cases.escalationDeadline} IS NOT NULL AND ${cases.escalationDeadline} <= ${now}`)).returning();
      const second = await tx.update(cases).set({ status: 'ESCALATION_OVERDUE' }).where(and(inArray(cases.status, ['ESCALATED', 'IN_REVIEW']), sql`${cases.escalationDeadline} IS NOT NULL AND ${cases.escalationDeadline} <= ${now}`)).returning();
      for (const item of [...first, ...second]) await appendOutbox(tx, 'DisputeEscalated', item.id, item.decisionVersion, { caseId: item.id, status: item.status });
      return [...first, ...second];
    });
  }
  async approveDispute(input: { caseId: string; expectedVersion: number; approvalNonce: string; approverId: string; signerWallet: string; decisionDigest: string; signatureRef: string; releaseToBuyer: boolean }) {
    return this.db.transaction(async (tx: Database) => {
      const found = await tx.select().from(cases).where(and(eq(cases.id, input.caseId), eq(cases.decisionVersion, input.expectedVersion))).limit(1);
      const dispute = found[0]; if (!dispute) throw new Error('STALE_CASE_VERSION');
      if (!['IN_REVIEW', 'ESCALATED'].includes(dispute.status)) throw new Error('CASE_NOT_APPROVABLE');
      const approverRows = await tx.select().from(users).where(eq(users.id, input.approverId)).limit(1);
      const approver = approverRows[0];
      if (!approver || !['ADMIN', 'REVIEWER'].includes(approver.role) || approver.status === 'SUSPENDED') throw new Error('APPROVER_NOT_AUTHORIZED');
      const previous = await tx.select().from(caseApprovals).where(and(eq(caseApprovals.caseId, input.caseId), eq(caseApprovals.decisionVersion, input.expectedVersion))).limit(10);
      if (previous.some((approval: any) => approval.approverId === input.approverId)) throw new Error('DUPLICATE_APPROVAL');
      if (previous.some((approval: any) => approval.signerWallet.toLowerCase() === input.signerWallet.toLowerCase())) throw new Error('DISTINCT_DISPUTE_SIGNERS_REQUIRED');
      const orderRows = dispute.orderId ? await tx.select().from(orders).where(eq(orders.id, dispute.orderId)).limit(1) : [];
      const order = orderRows[0];
      if (dispute.orderId && !order) throw new Error('DISPUTE_ORDER_NOT_FOUND');
      if (order) {
        const rpcUrl = process.env.SEPOLIA_RPC_URL; const proxy = process.env.SEPOLIA_PROXY;
        if (!rpcUrl || !proxy) throw new Error('DISPUTE_CHAIN_STATE_PROVIDER_REQUIRED');
        const provider = new JsonRpcProvider(rpcUrl, order.chainId, { staticNetwork: true });
        const chainOrder = await new Contract(proxy, ['function getOrder(bytes32) view returns (tuple(address buyer,address seller,address asset,uint256 netAmount,uint256 feeAmount,uint256 grossAmount,uint64 deadline,uint8 state,uint256 quoteNonce,uint256 paymentNonce,uint256 disputeNonce,bytes32 quoteHash,address treasury,uint256 feeBps,bytes3 fiatCurrency))'], provider).getOrder(order.orderId);
        if (Number(chainOrder.state) !== 4) throw new Error('ONCHAIN_ORDER_NOT_DISPUTED');
        if (BigInt(chainOrder.disputeNonce) !== BigInt(input.approvalNonce)) throw new Error('ONCHAIN_DISPUTE_NONCE_MISMATCH');
      }
      const authorizedWallet = order ? await tx.select().from(wallets).where(and(eq(wallets.userId, input.approverId), eq(wallets.address, input.signerWallet.toLowerCase()), eq(wallets.chainId, order.chainId))).limit(1) : await tx.select().from(wallets).where(and(eq(wallets.userId, input.approverId), eq(wallets.address, input.signerWallet.toLowerCase()))).limit(1);
      if (!authorizedWallet[0]) throw new Error('DISPUTE_SIGNER_WALLET_NOT_AUTHORIZED');
      if (!/^0x[0-9a-fA-F]{130}$/.test(input.signatureRef)) throw new Error('DISPUTE_SIGNATURE_INVALID');
      const evidenceCommitment = dispute.evidenceCommitment ?? '0x0000000000000000000000000000000000000000000000000000000000000000';
      const chainCaseId = keccak256(toUtf8Bytes(`trustrail-case-v1|${input.caseId}`));
      const verifyingContract = process.env.SEPOLIA_PROXY;
      if (!verifyingContract) throw new Error('DISPUTE_EIP712_VERIFIER_CONFIG_REQUIRED');
      const typedDecision = { orderId: order?.orderId ?? '', releaseToBuyer: input.releaseToBuyer, caseId: chainCaseId, evidenceCommitment, nonce: input.approvalNonce };
      const expectedDigest = disputeResolutionDigest(typedDecision, order?.chainId ?? 11155111, verifyingContract);
      if (input.decisionDigest.toLowerCase() !== expectedDigest.toLowerCase()) throw new Error('DISPUTE_DECISION_DIGEST_MISMATCH');
      let recovered: string;
      try { recovered = disputeSigner(typedDecision, order?.chainId ?? 11155111, verifyingContract, input.signatureRef); } catch { throw new Error('DISPUTE_SIGNATURE_INVALID'); }
      if (recovered.toLowerCase() !== input.signerWallet.toLowerCase()) throw new Error('DISPUTE_SIGNER_MISMATCH');
      await assertDisputeRole([input.signerWallet]);
      await tx.insert(caseApprovals).values({ caseId: input.caseId, decisionVersion: input.expectedVersion, approverId: input.approverId, signerWallet: input.signerWallet.toLowerCase(), decisionDigest: input.decisionDigest, signatureRef: input.signatureRef, releaseToBuyer: input.releaseToBuyer });
      const approvals = [...previous, { ...input, releaseToBuyer: input.releaseToBuyer }];
      if (approvals.length < 2) return { case: dispute, approvalCount: approvals.length, resolved: false, intent: null };
      if (approvals.some((approval: any) => Boolean(approval.releaseToBuyer) !== input.releaseToBuyer)) throw new Error('CONFLICTING_APPROVALS');
      if (approvals.some((approval: any) => approval.decisionDigest !== input.decisionDigest)) throw new Error('CONFLICTING_DECISION_DIGEST');
      await assertDisputeRole(approvals.map((approval: any) => approval.signerWallet));
      for (const approval of approvals) {
        let signer: string;
        try { signer = disputeSigner(typedDecision, order?.chainId ?? 11155111, verifyingContract, approval.signatureRef); } catch { throw new Error('DISPUTE_SIGNATURE_INVALID'); }
        if (signer.toLowerCase() !== approval.signerWallet.toLowerCase()) throw new Error('DISPUTE_SIGNER_MISMATCH');
      }
      const updated = await tx.update(cases).set({ status: 'SETTLEMENT_PENDING', decisionVersion: sql`${cases.decisionVersion} + 1` }).where(and(eq(cases.id, input.caseId), eq(cases.decisionVersion, input.expectedVersion))).returning();
      if (!updated[0]) throw new Error('STALE_CASE_VERSION');
      let intent: any = null;
      if (dispute.orderId) {
        // EscrowManager.resolveDispute requires the finalized on-chain DISPUTED
        // state for both outcomes. PAYMENT_MARKED is only the pre-dispute state.
        const nextSettlementState = disputeSettlementState(order.chainState, input.releaseToBuyer);
        const action = input.releaseToBuyer ? 'DISPUTE_RELEASE' : 'DISPUTE_REFUND';
        const status = 'PENDING';
        await tx.update(orders).set({ chainState: nextSettlementState, stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.id, order.id), eq(orders.chainState, 'DISPUTED')));
        const payloadHash = `0x${createHash('sha256').update(JSON.stringify({ caseId: input.caseId, orderId: order.id, action, approvalVersion: input.expectedVersion })).digest('hex')}`;
        const approvalSignatures = approvals.map((approval: any) => approval.signatureRef);
        const payload = { execution: status === 'PENDING' ? 'RELAYER' : 'MANUAL_REVIEW', functionName: 'resolveDispute', args: [order.orderId, input.releaseToBuyer, chainCaseId, evidenceCommitment, input.approvalNonce, approvalSignatures], caseId: input.caseId, orderId: order.id, action, releasedToBuyer: input.releaseToBuyer, decisionDigest: input.decisionDigest, approvals: approvals.map((approval: any) => ({ approverId: approval.approverId, signerWallet: approval.signerWallet })) };
        const intents = await tx.insert(txIntents).values({ actorId: input.approverId, action, orderId: order.id, payloadHash, payload, status, signerRef: 'RELAYER', txHashes: [] }).returning(); intent = intents[0] ?? null;
      }
      await appendOutbox(tx, 'DisputeSettlementRequested', input.caseId, updated[0].decisionVersion, { caseId: input.caseId, orderId: dispute.orderId ?? null, releaseToBuyer: input.releaseToBuyer, intentId: intent?.id ?? null });
      return { case: updated[0], approvalCount: approvals.length, resolved: true, intent };
    });
  }
}

export class NegotiationRepository {
  constructor(private readonly db: Database) {}
  async byId(id: string) { const rows = await this.db.select().from(negotiations).where(eq(negotiations.id, id)).limit(1); return rows[0] ?? null; }
  async forActor(userId: string) { return this.db.select().from(negotiations).where(or(eq(negotiations.buyerId, userId), eq(negotiations.sellerId, userId))).orderBy(desc(negotiations.createdAt)); }
  async create(input: typeof negotiations.$inferInsert) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(negotiations).values(input).returning(); const item = rows[0]; await appendOutbox(tx, 'NegotiationCreated', item.id, item.version, { negotiationId: item.id, listingId: item.listingId, buyerId: item.buyerId, sellerId: item.sellerId }); return item; }); }
  async offers(negotiationId: string) { return this.db.select().from(offers).where(eq(offers.negotiationId, negotiationId)).orderBy(desc(offers.version)); }
  async offerById(id: string) { const rows = await this.db.select().from(offers).where(eq(offers.id, id)).limit(1); return rows[0] ?? null; }
  async addOffer(input: typeof offers.$inferInsert) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(offers).values(input).returning(); const item = rows[0]; await appendOutbox(tx, 'OfferCreated', item.id, item.version, { offerId: item.id, negotiationId: item.negotiationId, version: item.version }); return item; }); }
  async accept(id: string, expectedVersion: number, offerId: string) { return this.db.transaction(async (tx: Database) => { const rows = await tx.update(negotiations).set({ status: 'ACCEPTED', acceptedOfferId: offerId, version: sql`${negotiations.version} + 1` }).where(and(eq(negotiations.id, id), eq(negotiations.version, expectedVersion), eq(negotiations.status, 'OPEN'))).returning(); if (!rows[0]) throw new Error('STALE_NEGOTIATION_VERSION'); await appendOutbox(tx, 'NegotiationAccepted', id, rows[0].version, { negotiationId: id, offerId, version: rows[0].version }); return rows[0]; }); }
}

export class OrderRepository {
  constructor(private readonly db: Database) {}
  async byId(id: string) { const rows = await this.db.select().from(orders).where(or(eq(orders.id, id), eq(orders.orderId, id))).limit(1); return rows[0] ?? null; }
  async forActor(userId: string) { return this.db.select({ order: orders }).from(orders).innerJoin(wallets, or(eq(orders.buyerWalletId, wallets.id), eq(orders.sellerWalletId, wallets.id))).where(eq(wallets.userId, userId)).orderBy(desc(orders.createdAt)); }
  async create(input: any) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(orders).values(input).returning(); const item = rows[0]; await appendOutbox(tx, 'OrderCreated', item.id, item.stateVersion, { orderId: item.id, chainOrderId: item.orderId, offerId: item.offerId }); return item; }); }
  async transition(id: string, expectedVersion: number, from: string[], to: string) { const rows = await this.db.update(orders).set({ chainState: to, stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.id, id), eq(orders.stateVersion, expectedVersion), inArray(orders.chainState, from))).returning(); if (!rows[0]) throw new Error('STALE_OR_INVALID_ORDER_STATE'); return rows[0]; }
  async expireDue(now = new Date()) { return this.db.transaction(async (tx: Database) => { const due = await tx.select({ order: orders, offer: offers, negotiation: negotiations }).from(orders).innerJoin(offers, eq(orders.offerId, offers.id)).innerJoin(negotiations, eq(offers.negotiationId, negotiations.id)).where(and(eq(orders.chainState, 'LOCKED'), sql`${orders.deadline} IS NOT NULL AND ${orders.deadline} <= ${now}`)); const expired = []; for (const row of due) { const changed = await new OrderRepository(tx).transition(row.order.id, row.order.stateVersion, ['LOCKED'], 'EXPIRY_PENDING'); const payload = { execution: 'RELAYER', functionName: 'expireOrder', args: [row.order.orderId], orderId: row.order.orderId, listingId: row.negotiation.listingId, amountRaw: row.order.netRaw.toString(), previousChainState: row.order.chainState }; const payloadHash = `0x${createHash('sha256').update(JSON.stringify({ action: 'EXPIRE_ORDER', payload })).digest('hex')}`; const intent = await tx.insert(txIntents).values({ action: 'EXPIRE_ORDER', orderId: row.order.id, payloadHash, payload, status: 'PENDING', txHashes: [] }).returning(); await tx.insert(outbox).values({ aggregateId: row.order.id, aggregateVersion: changed.stateVersion, eventType: 'OrderExpiryRequested', payload: { orderId: row.order.id, intentId: intent[0]?.id } }); expired.push(changed); } return expired; }); }
  async createReserved(listingId: string, amount: bigint, input: any, expectedListingRevision?: number) { return this.db.transaction(async (tx: Database) => { await new ListingRepository(tx).reserve(listingId, amount, expectedListingRevision); return new OrderRepository(tx).create(input); }); }
  async ensureSigningNonces(id: string) {
    return this.db.transaction(async (tx: Database) => {
      const current = await tx.execute(sql`SELECT id, quote_nonce, buyer_permit_nonce, seller_permit_nonce, buyer_wallet_id, seller_wallet_id FROM orders WHERE id = ${id} FOR UPDATE`);
      const order = current.rows?.[0]; if (!order) throw new Error('ORDER_NOT_FOUND');
      if (order.quote_nonce !== null && order.buyer_permit_nonce !== null && order.seller_permit_nonce !== null) return order;
      const seller = await tx.execute(sql`UPDATE wallets SET next_quote_nonce = next_quote_nonce + 1 WHERE id = ${order.seller_wallet_id} RETURNING next_quote_nonce - 1 AS nonce`);
      const buyer = await tx.execute(sql`UPDATE wallets SET next_permit_nonce = next_permit_nonce + 1 WHERE id = ${order.buyer_wallet_id} RETURNING next_permit_nonce - 1 AS nonce`);
      const sellerPermit = await tx.execute(sql`UPDATE wallets SET next_permit_nonce = next_permit_nonce + 1 WHERE id = ${order.seller_wallet_id} RETURNING next_permit_nonce - 1 AS nonce`);
      if (!seller.rows?.[0] || !buyer.rows?.[0] || !sellerPermit.rows?.[0]) throw new Error('SIGNING_NONCE_ALLOCATION_FAILED');
      const updated = await tx.execute(sql`UPDATE orders SET quote_nonce = ${seller.rows[0].nonce}, buyer_permit_nonce = ${buyer.rows[0].nonce}, seller_permit_nonce = ${sellerPermit.rows[0].nonce} WHERE id = ${id} RETURNING *`);
      return updated.rows?.[0];
    });
  }
  async transitionAndRestore(id: string, listingId: string, amount: bigint, expectedVersion: number, from: string[], to: string) { return this.db.transaction(async (tx: Database) => { const transitioned = await new OrderRepository(tx).transition(id, expectedVersion, from, to); await new ListingRepository(tx).restore(listingId, amount); await appendOutbox(tx, 'OrderStateChanged', id, transitioned.stateVersion, { orderId: id, state: to, restoredListingId: listingId, amountRaw: amount.toString() }); return transitioned; }); }
  async createIntent(input: typeof txIntents.$inferInsert) { return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(txIntents).values(input).returning(); const item = rows[0]; const orderId = (input as typeof input & { orderId?: string | null }).orderId ?? null; await appendOutbox(tx, 'TransactionIntentRequested', orderId, 1, { intentId: item.id, action: input.action, orderId }); return item; }); }
  async requestChainAction(id: string, expectedVersion: number, from: string[], pendingState: string, action: string, payload: Record<string, unknown>, actorId: string) {
    return this.db.transaction(async (tx: Database) => {
      const found = await tx.select().from(orders).where(eq(orders.id, id)).limit(1);
      const current = found[0];
      if (!current || current.stateVersion !== expectedVersion || !from.includes(current.chainState)) throw new Error('STALE_OR_INVALID_ORDER_STATE');
      const changed = await tx.update(orders).set({ chainState: pendingState, stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.id, id), eq(orders.stateVersion, expectedVersion), inArray(orders.chainState, from))).returning();
      if (!changed[0]) throw new Error('STALE_OR_INVALID_ORDER_STATE');
      const intentPayload = { ...payload, previousChainState: current.chainState };
      const payloadHash = `0x${createHash('sha256').update(JSON.stringify({ orderId: id, action, payload: intentPayload })).digest('hex')}`;
      const intent = await tx.insert(txIntents).values({ actorId, action, orderId: id, payloadHash, payload: intentPayload, status: payload.execution === 'USER_SIGNED' ? 'USER_SIGNED' : 'PENDING', txHashes: [] }).returning();
      await tx.insert(outbox).values({ aggregateId: id, aggregateVersion: changed[0].stateVersion, eventType: 'OrderActionRequested', payload: { orderId: id, action, state: changed[0].chainState, intentId: intent[0]?.id } });
      return { order: changed[0], intent: intent[0] };
    });
  }
}

export class IdempotencyRepository {
  constructor(private readonly db: Database) {}
  async claim(actorId: string, operation: string, key: string, bodyHash: string, expiresAt: Date): Promise<{ fresh: boolean; record: any }> {
    const inserted = await this.db.insert(idempotencyKeys).values({ actorId, operation, key, bodyHash, expiresAt }).onConflictDoNothing().returning();
    if (inserted[0]) return { fresh: true, record: inserted[0] };
    const rows = await this.db.select().from(idempotencyKeys).where(and(eq(idempotencyKeys.actorId, actorId), eq(idempotencyKeys.operation, operation), eq(idempotencyKeys.key, key))).limit(1);
    const record = rows[0];
    if (!record) throw new Error('IDEMPOTENCY_CLAIM_LOST');
    if (record.bodyHash !== bodyHash) throw new Error('IDEMPOTENCY_BODY_MISMATCH');
    if (record.expiresAt <= new Date()) { await this.db.delete(idempotencyKeys).where(and(eq(idempotencyKeys.actorId, actorId), eq(idempotencyKeys.operation, operation), eq(idempotencyKeys.key, key))); return this.claim(actorId, operation, key, bodyHash, expiresAt); }
    return { fresh: false, record };
  }
  async complete(actorId: string, operation: string, key: string, resultRef: unknown) { const rows = await this.db.update(idempotencyKeys).set({ resultRef }).where(and(eq(idempotencyKeys.actorId, actorId), eq(idempotencyKeys.operation, operation), eq(idempotencyKeys.key, key))).returning(); return rows[0] ?? null; }
  async release(actorId: string, operation: string, key: string) { await this.db.delete(idempotencyKeys).where(and(eq(idempotencyKeys.actorId, actorId), eq(idempotencyKeys.operation, operation), eq(idempotencyKeys.key, key), sql`${idempotencyKeys.resultRef} IS NULL`)); }
}

export class OutboxRepository {
  constructor(private readonly db: Database) {}
  async claim(leaseMs = 30_000) { const result = await this.db.execute(sql`WITH candidates AS (SELECT event_id FROM outbox WHERE ((state = 'PENDING' AND next_run_at <= now()) OR (state = 'PROCESSING' AND lease_until IS NOT NULL AND lease_until <= now())) ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 100) UPDATE outbox SET state = 'PROCESSING', lease_until = now() + (${leaseMs} * interval '1 millisecond'), attempts = attempts + 1 WHERE event_id IN (SELECT event_id FROM candidates) RETURNING *`); return result.rows ?? []; }
  async markPublished(eventId: string) { await this.db.update(outbox).set({ state: 'PUBLISHED', leaseUntil: null }).where(eq(outbox.eventId, eventId)); }
  async markFailed(eventId: string, nextRunAt: Date, dead = false) { await this.db.update(outbox).set({ state: dead ? 'DEAD' : 'PENDING', nextRunAt, leaseUntil: null }).where(eq(outbox.eventId, eventId)); }
}

export class TxIntentRepository {
  constructor(private readonly db: Database) {}
  async userIntent(id: string, actorId: string) { const rows = await this.db.select().from(txIntents).where(and(eq(txIntents.id, id), eq(txIntents.actorId, actorId))).limit(1); return rows[0] ?? null; }
  async admissionIntentAuthorized(intent: any) {
    const payload = (intent?.payload ?? {}) as Record<string, unknown>;
    if (payload.execution !== 'ADMISSION_ROLE' || typeof payload.walletAddress !== 'string') return false;
    const walletRows = await this.db.select({ wallet: wallets, user: users }).from(wallets).innerJoin(users, eq(wallets.userId, users.id)).where(and(eq(wallets.chainId, 11155111), eq(wallets.address, String(payload.walletAddress).toLowerCase()))).limit(1);
    const current = walletRows[0]; if (!current) return false;
    const approved = Array.isArray(payload.args) && payload.args[1] === true;
    const caseId = typeof payload.approvedKycCaseId === 'string' ? payload.approvedKycCaseId : null;
    const revision = payload.approvedRevision === null || payload.approvedRevision === undefined ? null : Number(payload.approvedRevision);
    const casesForUser = await this.db.select().from(kycCases).where(eq(kycCases.userId, current.user.id)).orderBy(desc(kycCases.updatedAt)).limit(1);
    const kyc = casesForUser[0];
    if (approved) return current.user.status === 'APPROVED' && !!kyc && kyc.status === 'APPROVED' && (!caseId || kyc.id === caseId) && (revision === null || kyc.approvedRevision === revision);
    return current.user.status !== 'APPROVED' || !kyc || kyc.status !== 'APPROVED' || (caseId !== null && kyc.id === caseId && revision !== null && kyc.approvedRevision !== revision);
  }
  private async restoreOrderForIntent(tx: Database, row: any) {
    const payload = (row?.payload ?? {}) as Record<string, unknown>;
    const previous = typeof payload.previousChainState === 'string' ? payload.previousChainState : null;
    const orderId = row?.order_id ?? row?.orderId;
    if (!previous || !orderId) return;
    await tx.update(orders).set({ chainState: previous, stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.id, orderId), sql`${orders.chainState} IN ('LOCK_PENDING','PAYMENT_PENDING','CANCEL_PENDING','RELEASE_PENDING','DISPUTE_PENDING')`));
    await appendOutbox(tx, 'OrderActionRolledBack', orderId, null, { orderId, state: previous, intentId: row.id });
  }
  async submitUserHash(id: string, actorId: string, txHash: string) {
    const result = await this.db.execute(sql`UPDATE tx_intents SET status = 'SUBMITTED', tx_hashes = COALESCE(tx_hashes, '[]'::jsonb) || ${JSON.stringify([txHash])}::jsonb WHERE id = ${id} AND actor_id = ${actorId} AND COALESCE(payload->>'execution','') = 'USER_SIGNED' AND status IN ('PENDING','USER_SIGNED','REORGED') RETURNING *`);
    return result.rows?.[0] ?? null;
  }
  async confirmUserByHash(txHash: string) { const result = await this.db.execute(sql`UPDATE tx_intents SET status = 'CONFIRMED', lease_until = NULL WHERE COALESCE(payload->>'execution','') = 'USER_SIGNED' AND status = 'SUBMITTED' AND tx_hashes @> ${JSON.stringify([txHash])}::jsonb RETURNING *`); return result.rows ?? []; }
  async revertUserByHash(txHash: string) { return this.db.transaction(async (tx: Database) => { const result = await tx.execute(sql`UPDATE tx_intents SET status = 'REVERTED', lease_until = NULL WHERE COALESCE(payload->>'execution','') = 'USER_SIGNED' AND status = 'SUBMITTED' AND tx_hashes @> ${JSON.stringify([txHash])}::jsonb RETURNING *`); for (const row of result.rows ?? []) await this.restoreOrderForIntent(tx, row); return result.rows ?? []; }); }
  async reorgByHash(txHash: string) { return this.db.transaction(async (tx: Database) => { const result = await tx.execute(sql`UPDATE tx_intents SET status = CASE WHEN COALESCE(payload->>'execution','') = 'USER_SIGNED' THEN 'REORGED' ELSE 'PENDING' END, lease_until = NULL WHERE tx_hashes @> ${JSON.stringify([txHash])}::jsonb AND status IN ('SUBMITTED','CONFIRMED') RETURNING *`); for (const row of result.rows ?? []) await this.restoreOrderForIntent(tx, row); return result.rows ?? []; }); }
  async claim(leaseMs = 30_000) { const result = await this.db.execute(sql`WITH candidates AS (SELECT id FROM tx_intents WHERE ((status IN ('PENDING','SIGNED','SUBMITTED')) OR (status = 'PROCESSING' AND lease_until IS NOT NULL AND lease_until <= now())) AND (lease_until IS NULL OR lease_until <= now()) AND COALESCE(payload->>'execution', 'RELAYER') IN ('RELAYER','ADMISSION_ROLE') ORDER BY "createdAt" FOR UPDATE SKIP LOCKED LIMIT 25) UPDATE tx_intents SET status = 'PROCESSING', signer_ref = COALESCE(signer_ref, CASE WHEN payload->>'execution' = 'ADMISSION_ROLE' THEN 'ADMISSION_ROLE' ELSE 'RELAYER' END), lease_until = now() + (${leaseMs} * interval '1 millisecond'), attempts = attempts + 1, fence = fence + 1 WHERE id IN (SELECT id FROM candidates) RETURNING *`); return result.rows ?? []; }
  async reserveNonce(id: string, fence: number, nonce: number, signerRef = 'RELAYER') { const result = await this.db.execute(sql`UPDATE tx_intents SET nonce = ${nonce} WHERE id = ${id} AND fence = ${fence} AND status = 'PROCESSING' AND nonce IS NULL AND NOT EXISTS (SELECT 1 FROM tx_intents WHERE signer_ref = ${signerRef} AND nonce = ${nonce} AND status IN ('PROCESSING','SIGNED','SUBMITTED') AND id <> ${id}) RETURNING *`); return result.rows?.[0] ?? null; }
  async markSigned(id: string, fence: number, txHash: string, signedTransaction: string, nonce: number) { const result = await this.db.execute(sql`UPDATE tx_intents SET status = 'SIGNED', lease_until = NULL, signed_transaction = ${signedTransaction}, nonce = ${nonce}, tx_hashes = COALESCE(tx_hashes, '[]'::jsonb) || ${JSON.stringify([txHash])}::jsonb WHERE id = ${id} AND fence = ${fence} AND status = 'PROCESSING' RETURNING *`); return result.rows?.[0] ?? null; }
  async markSubmitted(id: string, fence: number, txHash: string) { const result = await this.db.execute(sql`UPDATE tx_intents SET status = 'SUBMITTED', lease_until = NULL, tx_hashes = COALESCE(tx_hashes, '[]'::jsonb) || ${JSON.stringify([txHash])}::jsonb WHERE id = ${id} AND fence = ${fence} AND status IN ('PROCESSING','SIGNED') RETURNING *`); return result.rows?.[0] ?? null; }
  async markRecoveredSubmitted(id: string, fence: number) { const result = await this.db.execute(sql`UPDATE tx_intents SET status = 'SUBMITTED', lease_until = NULL WHERE id = ${id} AND fence = ${fence} AND status IN ('PROCESSING','SIGNED') RETURNING *`); return result.rows?.[0] ?? null; }
  async deferUnknown(id: string, fence: number, nextRunAt: Date) { const result = await this.db.execute(sql`UPDATE tx_intents SET status = 'SUBMITTED', lease_until = ${nextRunAt} WHERE id = ${id} AND fence = ${fence} AND status IN ('PROCESSING','SIGNED','SUBMITTED') RETURNING *`); return result.rows?.[0] ?? null; }
  async markConfirmed(id: string, fence: number) { const result = await this.db.execute(sql`UPDATE tx_intents SET status = 'CONFIRMED', lease_until = NULL WHERE id = ${id} AND fence = ${fence} AND status IN ('PROCESSING','SUBMITTED') RETURNING *`); return result.rows?.[0] ?? null; }
  async markReverted(id: string, fence: number) { return this.db.transaction(async (tx: Database) => { const result = await tx.execute(sql`UPDATE tx_intents SET status = 'REVERTED', lease_until = NULL WHERE id = ${id} AND fence = ${fence} AND status IN ('PROCESSING','SIGNED','SUBMITTED') RETURNING *`); if (result.rows?.[0]) await this.restoreOrderForIntent(tx, result.rows[0]); return result.rows?.[0] ?? null; }); }
  async markRecoveredConfirmed(id: string, fence: number) { const result = await this.db.execute(sql`UPDATE tx_intents SET status = 'CONFIRMED', lease_until = NULL WHERE id = ${id} AND fence = ${fence} AND status IN ('PROCESSING','SIGNED','SUBMITTED') RETURNING *`); return result.rows?.[0] ?? null; }
  async markFailed(id: string, fence: number, nextRunAt: Date, terminal = false) { return this.db.transaction(async (tx: Database) => { const result = await tx.execute(sql`UPDATE tx_intents SET status = ${terminal ? 'FAILED' : 'PENDING'}, lease_until = ${terminal ? null : nextRunAt} WHERE id = ${id} AND fence = ${fence} AND status IN ('PROCESSING','SIGNED') RETURNING *`); if (terminal && result.rows?.[0]) await this.restoreOrderForIntent(tx, result.rows[0]); return result.rows?.[0] ?? null; }); }
}

export class InboxRepository {
  constructor(private readonly db: Database) {}
  async claim(consumer: string, eventId: string) { const rows = await this.db.insert(inbox).values({ consumer, eventId }).onConflictDoNothing().returning(); return rows.length === 1; }
}

export class AuditRepository {
  constructor(private readonly db: Database) {}
  async append(input: any) { const rows = await this.db.insert(auditEvents).values(input).returning(); return rows[0]; }
  async forTarget(target: string, limit = 100) { return this.db.select().from(auditEvents).where(eq(auditEvents.target, target)).orderBy(desc(auditEvents.createdAt)).limit(limit); }
}

export class ChainRepository {
  constructor(private readonly db: Database) {}
  async checkpoint(chainId: number, profile: string) { const rows = await this.db.select().from(chainCheckpoints).where(and(eq(chainCheckpoints.chainId, chainId), eq(chainCheckpoints.profile, profile))).orderBy(desc(chainCheckpoints.blockNumber)).limit(1); return rows[0] ?? null; }
  async checkpointAt(chainId: number, profile: string, blockNumber: bigint) { const rows = await this.db.select().from(chainCheckpoints).where(and(eq(chainCheckpoints.chainId, chainId), eq(chainCheckpoints.profile, profile), eq(chainCheckpoints.blockNumber, blockNumber))).limit(1); return rows[0] ?? null; }
  async saveCheckpoint(input: any) { const rows = await this.db.insert(chainCheckpoints).values(input).onConflictDoUpdate({ target: [chainCheckpoints.chainId, chainCheckpoints.profile, chainCheckpoints.blockNumber], set: { blockHash: input.blockHash, parentHash: input.parentHash, scanCursor: input.scanCursor, finalized: input.finalized } }).returning(); return rows[0]; }
  async insertEvent(input: typeof chainEvents.$inferInsert) {
    const existing = await this.db.select().from(chainEvents).where(and(eq(chainEvents.chainId, input.chainId), eq(chainEvents.transactionHash, input.transactionHash), eq(chainEvents.logIndex, input.logIndex))).limit(1);
    if (existing[0]?.canonical) return null;
    if (existing[0]) {
      const incoming = input as typeof input & { orderId?: string; finalized?: boolean };
      const rows = await this.db.update(chainEvents).set({ blockNumber: incoming.blockNumber, blockHash: incoming.blockHash, eventName: incoming.eventName, orderId: incoming.orderId, payload: incoming.payload, canonical: true, finalized: incoming.finalized }).where(eq(chainEvents.id, existing[0].id)).returning();
      return rows[0] ?? null;
    }
    const rows = await this.db.insert(chainEvents).values(input).returning(); return rows[0] ?? null;
  }
  async reconcileAdmission(wallet: string, approved: boolean, epoch: bigint, blockNumber: bigint) {
    const rows = await this.db.update(wallets).set({ admissionStatus: approved ? 'APPROVED' : 'REVOKED', admissionEpoch: epoch, confirmedBlock: blockNumber }).where(and(eq(wallets.chainId, 11155111), eq(wallets.address, wallet.toLowerCase()))).returning();
    if (rows[0]) await appendOutbox(this.db, 'AdmissionUpdated', rows[0].id, Number(epoch), { walletId: rows[0].id, wallet: wallet.toLowerCase(), approved, epoch: epoch.toString(), blockNumber: blockNumber.toString() });
    return rows[0] ?? null;
  }
  async insertEventAndReconcile(input: typeof chainEvents.$inferInsert) { return this.db.transaction(async (tx: Database) => {
    const repo = new ChainRepository(tx); const inserted = await repo.insertEvent(input); if (!inserted) return null;
    if (['Deposit','Withdrawal','OrderCancelled','OrderExpired','PaymentMarked','DisputeOpened','Released','DisputeResolved'].includes(input.eventName)) await tx.update(txIntents).set({ status: 'CONFIRMED', leaseUntil: null }).where(and(eq(txIntents.status, 'SUBMITTED'), sql`${txIntents.payload}->>'execution' = 'USER_SIGNED'`, sql`${txIntents.txHashes} @> ${JSON.stringify([input.transactionHash])}::jsonb`));
    if (input.eventName === 'AdmissionUpdated') { const admission = input.payload as Record<string, unknown>; if (typeof admission.wallet !== 'string' || typeof admission.epoch !== 'string') throw new Error('ADMISSION_EVENT_PAYLOAD_INVALID'); await repo.reconcileAdmission(admission.wallet, admission.approved === true, BigInt(admission.epoch), input.blockNumber as bigint); }
    const event = input as typeof input & { orderId?: string }; let localOrderId: string | null = null;
    if (event.orderId) { const local = await tx.select({ id: orders.id }).from(orders).where(eq(orders.orderId, event.orderId)).limit(1); localOrderId = local[0]?.id ?? null; await repo.reconcileOrderWithin(tx, event.orderId, input.eventName, input.payload as Record<string, unknown>); }
    if (input.eventName === 'FeeUpdated' || input.eventName === 'TimelockCallExecuted') {
      const executed = await tx.select({ id: chainEvents.id, payload: chainEvents.payload }).from(chainEvents).where(and(eq(chainEvents.transactionHash, input.transactionHash), eq(chainEvents.eventName, 'TimelockCallExecuted'), eq(chainEvents.canonical, true)));
      const feeEvents = await tx.select({ id: chainEvents.id, payload: chainEvents.payload }).from(chainEvents).where(and(eq(chainEvents.transactionHash, input.transactionHash), eq(chainEvents.eventName, 'FeeUpdated'), eq(chainEvents.canonical, true)));
      for (const executedEvent of executed) for (const feeEvent of feeEvents) {
        const execution = executedEvent.payload as Record<string, unknown>;
        const fee = feeEvent.payload as Record<string, unknown>;
        const operationId = typeof execution.operationId === 'string' ? execution.operationId : null;
        const data = typeof execution.data === 'string' ? execution.data : null;
        let requestedRate: number | null = null;
        if (data) { try { const decoded = new Interface(['function setFeeBps(uint256)']).decodeFunctionData('setFeeBps', data); requestedRate = Number(decoded[0]); } catch { requestedRate = null; } }
        if (operationId && requestedRate !== null && feeExecutionMatches({ ...execution, operationId }, fee, String(process.env.SEPOLIA_PROXY ?? ''), requestedRate)) {
          await tx.update(feeProposals).set({ status: 'CONFIRMED', confirmedEventId: feeEvent.id ?? inserted.id }).where(and(eq(feeProposals.timelockOperation, operationId), eq(feeProposals.requestedRateBps, requestedRate), eq(feeProposals.status, 'APPROVED')));
        }
      }
    }
    await repo.appendLedger(tx, inserted.id, input.transactionHash, input.logIndex, input.eventName, input.payload as Record<string, unknown>, localOrderId); return inserted;
  }); }
  async markNonCanonical(chainId: number, profile: string, fromBlock: bigint) { return this.db.transaction(async (tx: Database) => {
    const affected = await tx.select().from(chainEvents).where(and(eq(chainEvents.chainId, chainId), eq(chainEvents.profile, profile), sql`${chainEvents.blockNumber} >= ${fromBlock}`, eq(chainEvents.canonical, true)));
    const ids = affected.map((event: any) => event.id); const orderIds = [...new Set(affected.map((event: any) => event.orderId).filter(Boolean))] as string[];
    if (ids.length) await tx.delete(ledgerEntries).where(inArray(ledgerEntries.chainEventId, ids));
    await tx.update(chainEvents).set({ canonical: false }).where(and(eq(chainEvents.chainId, chainId), eq(chainEvents.profile, profile), sql`${chainEvents.blockNumber} >= ${fromBlock}`));
    await tx.delete(chainCheckpoints).where(and(eq(chainCheckpoints.chainId, chainId), eq(chainCheckpoints.profile, profile), sql`${chainCheckpoints.blockNumber} >= ${fromBlock}`));
    for (const orderId of orderIds) {
      const canonical = await tx.select({ eventName: chainEvents.eventName, payload: chainEvents.payload }).from(chainEvents).where(and(eq(chainEvents.chainId, chainId), eq(chainEvents.profile, profile), eq(chainEvents.orderId, orderId), eq(chainEvents.canonical, true))).orderBy(chainEvents.blockNumber, chainEvents.logIndex);
      const replay = replayCanonicalOrderState(canonical as any);
      await tx.update(orders).set({ chainState: replay.state, updatedAt: new Date(), stateVersion: sql`${orders.stateVersion} + 1` }).where(eq(orders.orderId, orderId));
      const disputeEvents = canonical.filter((event: any) => event.eventName === 'DisputeOpened' || event.eventName === 'DisputeResolved');
      const localOrder = (await tx.select({ id: orders.id }).from(orders).where(eq(orders.orderId, orderId)).limit(1))[0];
      if (localOrder) {
        const linkedCases = await tx.select({ id: cases.id }).from(cases).where(eq(cases.orderId, localOrder.id));
        const recoveredCaseStatus = canonicalDisputeCaseStatus(disputeEvents as any, affected.some((event: any) => event.orderId === orderId && (event.eventName === 'DisputeOpened' || event.eventName === 'DisputeResolved')));
        if (recoveredCaseStatus) {
          await tx.update(cases).set({ status: recoveredCaseStatus, decisionVersion: sql`${cases.decisionVersion} + 1` }).where(eq(cases.orderId, localOrder.id));
          if (recoveredCaseStatus === 'OPEN' && !disputeEvents.length) {
          if (linkedCases.length) await tx.delete(caseApprovals).where(inArray(caseApprovals.caseId, linkedCases.map((item: any) => item.id)));
          }
        }
      }
      const orphanedRestores = affected.filter((event: any) => event.orderId === orderId && (event.eventName === 'OrderCancelled' || event.eventName === 'OrderExpired' || (event.eventName === 'DisputeResolved' && (event.payload as any)?.releasedToBuyer !== true)));
      if (orphanedRestores.length) { const row = (await tx.select({ id: orders.id, offerId: orders.offerId, netRaw: orders.netRaw }).from(orders).where(eq(orders.orderId, orderId)).limit(1))[0]; const listing = row ? (await tx.select({ listingId: negotiations.listingId }).from(offers).innerJoin(negotiations, eq(offers.negotiationId, negotiations.id)).where(eq(offers.id, row.offerId)).limit(1))[0] : null; if (listing) await new ListingRepository(tx).undoRestore(listing.listingId, BigInt(row.netRaw) * BigInt(orphanedRestores.length)); }
    }
    const admissionEvents = affected.filter((event: any) => event.eventName === 'AdmissionUpdated');
    for (const orphaned of admissionEvents) {
      const wallet = String((orphaned.payload as any)?.wallet ?? '').toLowerCase();
      if (!wallet) continue;
      const surviving = await tx.select({ payload: chainEvents.payload, blockNumber: chainEvents.blockNumber }).from(chainEvents).where(and(eq(chainEvents.chainId, chainId), eq(chainEvents.profile, profile), eq(chainEvents.eventName, 'AdmissionUpdated'), eq(chainEvents.canonical, true), sql`lower(${chainEvents.payload}->>'wallet') = ${wallet}`)).orderBy(desc(chainEvents.blockNumber)).limit(1);
      const payload = surviving[0]?.payload as any;
      await tx.update(wallets).set({ admissionStatus: payload?.approved === true ? 'APPROVED' : payload ? 'REVOKED' : 'PENDING', admissionEpoch: payload?.epoch === undefined ? null : BigInt(String(payload.epoch)), confirmedBlock: surviving[0]?.blockNumber ?? null }).where(and(eq(wallets.chainId, chainId), eq(wallets.address, wallet)));
    }
    const orphanedHashes = affected.map((event: any) => event.transactionHash); if (orphanedHashes.length) await tx.update(txIntents).set({ status: sql`CASE WHEN COALESCE(${txIntents.payload}->>'execution','') = 'USER_SIGNED' THEN 'REORGED' ELSE 'PENDING' END`, leaseUntil: null }).where(and(inArray(txIntents.status, ['SUBMITTED','CONFIRMED']), sql`${txIntents.txHashes} ?| ARRAY[${sql.join(orphanedHashes.map((hash: string) => sql`${hash}`), sql`, `)}]`));
    if (ids.length) await tx.update(feeProposals).set({ status: 'APPROVED', confirmedEventId: null }).where(inArray(feeProposals.confirmedEventId, ids));
    return affected.length;
  }); }
  private async appendLedger(db: Database, chainEventId: string, transactionHash: string, logIndex: number, eventName: string, payload: Record<string, unknown>, orderId: string | null) {
    const amount = (value: unknown) => typeof value === 'bigint' ? value : BigInt(String(value ?? 0));
    // Released has no asset field in the ABI. Resolve it from the authoritative
    // local order before writing the journal; never infer it from the wallet.
    let authoritativeAsset = payload.asset;
    if (!authoritativeAsset && orderId) {
      const rows = await db.select({ asset: orders.asset }).from(orders).where(eq(orders.id, orderId)).limit(1);
      authoritativeAsset = rows[0]?.asset;
    }
    const asset = String(authoritativeAsset ?? '0x0000000000000000000000000000000000000000').toLowerCase();
    const lines: Array<{ account: string; signedRaw: bigint }> = [];
    if (eventName === 'Deposit') { const value = amount(payload.amount); lines.push({ account: `wallet:${String(payload.account).toLowerCase()}`, signedRaw: value }, { account: 'escrow:available', signedRaw: -value }); }
    if (eventName === 'Withdrawal') { const value = amount(payload.amount); lines.push({ account: `escrow:available`, signedRaw: value }, { account: `wallet:${String(payload.recipient).toLowerCase()}`, signedRaw: -value }); }
    if (eventName === 'Released') { const net = amount(payload.netAmount); const fee = amount(payload.feeAmount); lines.push({ account: 'escrow:locked', signedRaw: -(net + fee) }, { account: `wallet:${String(payload.buyer).toLowerCase()}`, signedRaw: net }, { account: `treasury:${String(payload.treasury).toLowerCase()}`, signedRaw: fee }); }
    if (eventName === 'DisputeResolved' && orderId) {
      const orderRows = await db.select({ buyerWalletId: orders.buyerWalletId, sellerWalletId: orders.sellerWalletId, netRaw: orders.netRaw, feeRaw: orders.feeRaw }).from(orders).where(eq(orders.id, orderId)).limit(1);
      const order = orderRows[0];
      if (order) {
        const release = payload.releasedToBuyer === true;
        const net = BigInt(order.netRaw); const fee = BigInt(order.feeRaw);
        if (release) lines.push({ account: 'escrow:locked', signedRaw: -(net + fee) }, { account: `order:${orderId}:buyer`, signedRaw: net }, { account: `order:${orderId}:treasury`, signedRaw: fee });
        else lines.push({ account: 'escrow:locked', signedRaw: -(net + fee) }, { account: `order:${orderId}:seller`, signedRaw: net + fee });
      }
    }
    if (!lines.length || lines.reduce((sum, line) => sum + line.signedRaw, 0n) !== 0n) return;
    const journalId = `${transactionHash}:${logIndex}:${eventName}`;
    await db.insert(ledgerEntries).values(lines.map((line, index) => ({ chainEventId, journalId, line: index, account: line.account, asset, orderId, signedRaw: line.signedRaw })));
  }
  private async reconcileOrderWithin(db: Database, orderId: string, eventName: string, payload: Record<string, unknown> = {}) {
    const state: Record<string, string> = { OrderLocked: 'LOCKED', PaymentMarked: 'PAYMENT_MARKED', Released: 'RELEASED', OrderCancelled: 'CANCELLED', OrderExpired: 'EXPIRED', DisputeOpened: 'DISPUTED' };
    const next = eventName === 'DisputeResolved' ? disputeResolutionState(payload) : state[eventName];
    if (!next) return null;
    const tx = db;
      const found = await tx.select().from(orders).where(eq(orders.orderId, orderId)).limit(1);
      const current = found[0];
      if (!current) return null;
      if (eventName === 'DisputeResolved') {
        const disputeCases = await tx.select().from(cases).where(eq(cases.orderId, current.id));
        if (disputeCases.length) await tx.update(cases).set({ status: 'RESOLVED' }).where(inArray(cases.id, disputeCases.map((item: any) => item.id)));
      }
      let deadline: Date | undefined;
      if (eventName === 'OrderLocked' && payload.deadline !== undefined) {
        try { const seconds = BigInt(String(payload.deadline)); const millis = seconds * 1000n; if (millis <= BigInt(Number.MAX_SAFE_INTEGER)) deadline = new Date(Number(millis)); } catch { throw new Error('ORDER_LOCK_DEADLINE_INVALID'); }
      }
      if (current.chainState === next && !deadline) return current;
      if (current.chainState === next && deadline) {
        const synchronized = await tx.update(orders).set({ deadline, updatedAt: new Date() }).where(eq(orders.orderId, orderId)).returning();
        return synchronized[0] ?? current;
      }
      const rows = await tx.update(orders).set({ chainState: next, ...(deadline ? { deadline } : {}), stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.orderId, orderId), ne(orders.chainState, next))).returning();
      const updated = rows[0];
      if (!updated) return null;
      if (eventName === 'OrderCancelled' || eventName === 'OrderExpired' || (eventName === 'DisputeResolved' && payload.releasedToBuyer !== true)) {
        const offerRows = await tx.select({ negotiation: negotiations }).from(offers).innerJoin(negotiations, eq(offers.negotiationId, negotiations.id)).where(eq(offers.id, updated.offerId)).limit(1);
        const negotiation = offerRows[0]?.negotiation;
        if (negotiation) await new ListingRepository(tx).restore(negotiation.listingId, updated.netRaw);
      }
      return updated;
  }
  async reconcileOrder(orderId: string, eventName: string, payload: Record<string, unknown> = {}) { return this.db.transaction(async (tx: Database) => this.reconcileOrderWithin(tx, orderId, eventName, payload)); }
}

export class FeeRepository {
  constructor(private readonly db: Database) {}
  async proposals() { return this.db.select().from(feeProposals).orderBy(desc(feeProposals.createdAt)); }
  async create(input: any) { if (!Number.isInteger(input.requestedRateBps) || input.requestedRateBps < 20 || input.requestedRateBps > 200) throw new Error('FEE_RATE_OUT_OF_BOUNDS'); return this.db.transaction(async (tx: Database) => { const rows = await tx.insert(feeProposals).values(input).returning(); const proposal = rows[0]; await tx.insert(outbox).values({ aggregateId: proposal.id, aggregateVersion: 1, eventType: 'FeeProposalCreated', payload: { proposalId: proposal.id, requestedRateBps: proposal.requestedRateBps, timelockOperation: proposal.timelockOperation ?? null } }); return proposal; }); }
  async decide(id: string, status: string, approvalRef: string) { return this.db.transaction(async (tx: Database) => { const rows = await tx.update(feeProposals).set({ status, approvalRef }).where(eq(feeProposals.id, id)).returning(); if (!rows[0]) throw new Error('FEE_PROPOSAL_NOT_FOUND'); await appendOutbox(tx, 'FeeProposalDecided', id, 1, { proposalId: id, status }); return rows[0]; }); }
}
