import { and, desc, eq, ne, sql, or, inArray, lt, gt } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { getBytes, verifyMessage } from 'ethers';
import { auditEvents, cases, caseApprovals, chainCheckpoints, chainEvents, evidenceFiles, feeProposals, inbox, idempotencyKeys, kycCases, kycRevisions, ledgerEntries, listings, messages, negotiations, notifications, offers, orders, outbox, txIntents, users, wallets } from './schema';

type Database = { select: any; insert: any; update: any; delete: any; execute: any; transaction: any };
export class UserRepository {
  constructor(private readonly db: Database) {}
  async byPrivySubject(subject: string) { const rows = await this.db.select().from(users).where(eq(users.privySubject, subject)).limit(1); return rows[0] ?? null; }
  async create(subject: string, encryptedEmail: string | null = null) { const rows = await this.db.insert(users).values({ privySubject: subject, encryptedEmail }).returning(); return rows[0]; }
  async ensurePrivyUser(subject: string, encryptedEmail: string | null = null) {
    const inserted = await this.db.insert(users).values({ privySubject: subject, encryptedEmail }).onConflictDoNothing().returning();
    if (inserted[0]) return inserted[0];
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
    if (inserted[0]) return inserted[0];
    const raced = await this.db.select().from(wallets).where(and(eq(wallets.chainId, chainId), eq(wallets.address, normalized))).limit(1);
    if (!raced[0] || raced[0].userId !== userId) throw new Error('WALLET_OWNERSHIP_CONFLICT');
    return raced[0];
  }
  async suspend(userId: string) { const rows = await this.db.update(users).set({ status: 'SUSPENDED', authVersion: sql`${users.authVersion} + 1`, updatedAt: new Date() }).where(eq(users.id, userId)).returning(); return rows[0] ?? null; }
  async byId(userId: string) { const rows = await this.db.select().from(users).where(eq(users.id, userId)).limit(1); return rows[0] ?? null; }
  async list(limit = 100) { return this.db.select({ id: users.id, role: users.role, status: users.status, riskTier: users.riskTier, authVersion: users.authVersion, createdAt: users.createdAt }).from(users).orderBy(desc(users.createdAt)).limit(limit); }
  async setStatus(userId: string, status: string) { const rows = await this.db.update(users).set({ status, authVersion: sql`${users.authVersion} + 1`, updatedAt: new Date() }).where(eq(users.id, userId)).returning(); return rows[0] ?? null; }
}
export class WalletRepository {
  constructor(private readonly db: Database) {}
  async owned(userId: string, walletId: string) { const rows = await this.db.select().from(wallets).where(and(eq(wallets.id, walletId), eq(wallets.userId, userId))).limit(1); return rows[0] ?? null; }
  async forUser(userId: string) { return this.db.select().from(wallets).where(eq(wallets.userId, userId)).orderBy(desc(wallets.createdAt)); }
}

export class KycRepository {
  constructor(private readonly db: Database) {}
  async activeCase(userId: string) { const rows = await this.db.select().from(kycCases).where(and(eq(kycCases.userId, userId), ne(kycCases.status, 'REJECTED'))).orderBy(desc(kycCases.updatedAt)).limit(1); return rows[0] ?? null; }
  async createCase(userId: string) { const rows = await this.db.insert(kycCases).values({ userId, status: 'DRAFT', currentRevision: 0 }).returning(); return rows[0]; }
  async latestRevision(caseId: string) { const rows = await this.db.select().from(kycRevisions).where(eq(kycRevisions.caseId, caseId)).orderBy(desc(kycRevisions.version)).limit(1); return rows[0] ?? null; }
  async createRevision(caseId: string, version: number, encryptedForm: string, evidenceIds: string[]) { const rows = await this.db.insert(kycRevisions).values({ caseId, version, encryptedForm, selectedEvidenceIds: evidenceIds, status: 'DRAFT' }).returning(); await this.db.update(kycCases).set({ currentRevision: version, status: 'DRAFT', updatedAt: new Date() }).where(eq(kycCases.id, caseId)); return rows[0]; }
  async submit(caseId: string, version: number) { const rows = await this.db.update(kycRevisions).set({ status: 'SUBMITTED' }).where(and(eq(kycRevisions.caseId, caseId), eq(kycRevisions.version, version))).returning(); if (!rows[0]) throw new Error('KYC_REVISION_NOT_FOUND'); await this.db.update(kycCases).set({ status: 'SUBMITTED', updatedAt: new Date() }).where(eq(kycCases.id, caseId)); return rows[0]; }
  async status(userId: string) { const current = await this.activeCase(userId); if (!current) return null; return { case: current, revision: await this.latestRevision(current.id) }; }
  async byId(id: string) { const rows = await this.db.select().from(kycCases).where(eq(kycCases.id, id)).limit(1); return rows[0] ?? null; }
  async scheduleMeeting(id: string, eventId: string, requestId: string, slot: Date, allowedStatuses = ['APPROVED']) { const rows = await this.db.update(kycCases).set({ meetingEventId: eventId, meetingRequestId: requestId, slot, updatedAt: new Date() }).where(and(eq(kycCases.id, id), inArray(kycCases.status, allowedStatuses))).returning(); if (!rows[0]) throw new Error('KYC_NOT_SCHEDULABLE_OR_NOT_FOUND'); return rows[0]; }
  async review(id: string, expectedRevision: number, decision: 'APPROVED'|'REJECTED', reviewerId: string, reason: string) { return this.db.transaction(async (tx: Database) => { const currentRevision = await tx.select().from(kycRevisions).where(and(eq(kycRevisions.caseId, id), eq(kycRevisions.version, expectedRevision))).limit(1); if (decision === 'APPROVED') { const selected = Array.isArray(currentRevision[0]?.selectedEvidenceIds) ? currentRevision[0].selectedEvidenceIds as string[] : []; if (!selected.length) throw new Error('KYC_EVIDENCE_REQUIRED'); const evidence = await tx.select().from(evidenceFiles).where(and(inArray(evidenceFiles.id, selected), ne(evidenceFiles.quarantineStatus, 'DELETED'))); if (evidence.length !== selected.length) throw new Error('KYC_EVIDENCE_UNAVAILABLE'); } const rows = await tx.update(kycCases).set({ status: decision, approvedRevision: decision === 'APPROVED' ? expectedRevision : null, reviewerId, decisionReason: reason, updatedAt: new Date() }).where(and(eq(kycCases.id, id), eq(kycCases.currentRevision, expectedRevision), inArray(kycCases.status, ['SUBMITTED','IN_REVIEW']))).returning(); if (!rows[0]) throw new Error('STALE_OR_INVALID_KYC_REVIEW'); await tx.update(users).set({ status: decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', authVersion: sql`${users.authVersion} + 1`, updatedAt: new Date() }).where(eq(users.id, rows[0].userId)); return rows[0]; }); }
}
export class EvidenceRepository {
  constructor(private readonly db: Database) {}
  async create(input: any) { const rows = await this.db.insert(evidenceFiles).values(input).returning(); return rows[0]; }
  async byId(id: string) { const rows = await this.db.select().from(evidenceFiles).where(eq(evidenceFiles.id, id)).limit(1); return rows[0] ?? null; }
  async expired(now = new Date()) { return this.db.select().from(evidenceFiles).where(and(lt(evidenceFiles.retentionDeadline, now), ne(evidenceFiles.quarantineStatus, 'DELETED'))); }
  async markDeleted(id: string) { const rows = await this.db.update(evidenceFiles).set({ quarantineStatus: 'DELETED' }).where(eq(evidenceFiles.id, id)).returning(); return rows[0] ?? null; }
  async forSupportCase(supportCaseId: string) { return this.db.select().from(evidenceFiles).where(and(eq(evidenceFiles.supportCaseId, supportCaseId), ne(evidenceFiles.quarantineStatus, 'DELETED'))).orderBy(desc(evidenceFiles.createdAt)); }
}

export class ListingRepository {
  constructor(private readonly db: Database) {}
  async byId(id: string) { const rows = await this.db.select().from(listings).where(eq(listings.id, id)).limit(1); return rows[0] ?? null; }
  async active(asset?: string, fiatCurrency?: string) { const predicates = [eq(listings.status, 'ACTIVE')]; if (asset) predicates.push(eq(listings.asset, asset)); if (fiatCurrency) predicates.push(eq(listings.fiatCurrency, fiatCurrency)); return this.db.select().from(listings).where(and(...predicates)).orderBy(desc(listings.createdAt)); }
  async create(input: typeof listings.$inferInsert) { const rows = await this.db.insert(listings).values(input).returning(); return rows[0]; }
  async updateOwned(id: string, sellerWalletId: string, revision: number, changes: Partial<typeof listings.$inferInsert>) { const rows = await this.db.update(listings).set({ ...changes, revision: sql`${listings.revision} + 1`, updatedAt: new Date() }).where(and(eq(listings.id, id), eq(listings.sellerWalletId, sellerWalletId), eq(listings.revision, revision))).returning(); if (!rows[0]) throw new Error('STALE_OR_UNAUTHORIZED_LISTING'); return rows[0]; }
  async reserve(id: string, amount: bigint, expectedRevision?: number) { if (amount <= BigInt(0)) throw new Error('INVALID_RESERVATION_AMOUNT'); const predicates = [eq(listings.id, id), eq(listings.status, 'ACTIVE'), sql`${listings.remainingRaw} >= ${amount}`]; if (expectedRevision !== undefined) predicates.push(eq(listings.revision, expectedRevision)); const rows = await this.db.update(listings).set({ remainingRaw: sql`${listings.remainingRaw} - ${amount}`, revision: sql`${listings.revision} + 1`, updatedAt: new Date() }).where(and(...predicates)).returning(); if (!rows[0]) throw new Error('LISTING_INVENTORY_UNAVAILABLE_OR_STALE'); return rows[0]; }
  async restore(id: string, amount: bigint, expectedRevision?: number) { if (amount <= BigInt(0)) throw new Error('INVALID_RESTORATION_AMOUNT'); const predicates = [eq(listings.id, id)]; if (expectedRevision !== undefined) predicates.push(eq(listings.revision, expectedRevision)); const rows = await this.db.update(listings).set({ remainingRaw: sql`${listings.remainingRaw} + ${amount}`, revision: sql`${listings.revision} + 1`, updatedAt: new Date() }).where(and(...predicates)).returning(); if (!rows[0]) throw new Error('LISTING_RESTORATION_STALE'); return rows[0]; }
}

export class MessageRepository {
  constructor(private readonly db: Database) {}
  async thread(threadId: string, limit = 50) { return this.db.select().from(messages).where(and(sql`(${messages.orderId}::text = ${threadId} OR ${messages.negotiationId}::text = ${threadId})`)).orderBy(desc(messages.sequence)).limit(limit); }
  async append(input: any) { const rows = await this.db.insert(messages).values(input).returning(); return rows[0]; }
}

export class NotificationRepository {
  constructor(private readonly db: Database) {}
  async forRecipient(recipientId: string, limit = 50) { return this.db.select().from(notifications).where(eq(notifications.recipientId, recipientId)).orderBy(desc(notifications.createdAt)).limit(limit); }
  async since(recipientId: string, since: Date | undefined, limit = 100) { const predicate = since ? and(eq(notifications.recipientId, recipientId), gt(notifications.createdAt, since)) : eq(notifications.recipientId, recipientId); return this.db.select().from(notifications).where(predicate).orderBy(notifications.createdAt).limit(limit); }
  async create(input: typeof notifications.$inferInsert) { const rows = await this.db.insert(notifications).values(input).onConflictDoNothing().returning(); return rows[0] ?? null; }
  async markRead(id: string, recipientId: string) { const rows = await this.db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.id, id), eq(notifications.recipientId, recipientId))).returning(); if (!rows[0]) throw new Error('NOTIFICATION_NOT_FOUND'); return rows[0]; }
}

export class CaseRepository {
  constructor(private readonly db: Database) {}
  async create(input: typeof cases.$inferInsert) { const requestedDeadline = (input as typeof input & { escalationDeadline?: Date | null }).escalationDeadline; const rows = await this.db.insert(cases).values({ ...input, escalationDeadline: requestedDeadline ?? new Date(Date.now() + 24 * 60 * 60 * 1000) }).returning(); return rows[0]; }
  async byId(id: string) { const rows = await this.db.select().from(cases).where(eq(cases.id, id)).limit(1); return rows[0] ?? null; }
  async updateStatus(id: string, expectedVersion: number, status: string, reviewerId?: string, _reason?: string) { if (!['IN_REVIEW', 'REJECTED'].includes(status)) throw new Error('CASE_REVIEW_STATUS_INVALID'); const rows = await this.db.update(cases).set({ status, assignedReviewerId: reviewerId, decisionVersion: sql`${cases.decisionVersion} + 1` }).where(and(eq(cases.id, id), eq(cases.decisionVersion, expectedVersion), inArray(cases.status, ['OPEN', 'ESCALATED', 'IN_REVIEW']))).returning(); if (!rows[0]) throw new Error('STALE_CASE_VERSION'); return rows[0]; }
  async approvals(id: string, version: number) { return this.db.select().from(caseApprovals).where(and(eq(caseApprovals.caseId, id), eq(caseApprovals.decisionVersion, version))); }
  async addApproval(input: typeof caseApprovals.$inferInsert) { const rows = await this.db.insert(caseApprovals).values(input).returning(); return rows[0]; }
  async advanceEscalations(now = new Date()) {
    return this.db.transaction(async (tx: Database) => {
      const first = await tx.update(cases).set({ status: 'ESCALATED', escalationDeadline: new Date(now.getTime() + 24 * 60 * 60 * 1000) }).where(and(eq(cases.status, 'OPEN'), sql`${cases.escalationDeadline} IS NOT NULL AND ${cases.escalationDeadline} <= ${now}`)).returning();
      const second = await tx.update(cases).set({ status: 'ESCALATION_OVERDUE' }).where(and(inArray(cases.status, ['ESCALATED', 'IN_REVIEW']), sql`${cases.escalationDeadline} IS NOT NULL AND ${cases.escalationDeadline} <= ${now}`)).returning();
      return [...first, ...second];
    });
  }
  async approveDispute(input: { caseId: string; expectedVersion: number; approverId: string; signerWallet: string; decisionDigest: string; signatureRef: string; releaseToBuyer: boolean }) {
    return this.db.transaction(async (tx: Database) => {
      const found = await tx.select().from(cases).where(and(eq(cases.id, input.caseId), eq(cases.decisionVersion, input.expectedVersion))).limit(1);
      const dispute = found[0]; if (!dispute) throw new Error('STALE_CASE_VERSION');
      if (!['IN_REVIEW', 'ESCALATED'].includes(dispute.status)) throw new Error('CASE_NOT_APPROVABLE');
      const approverRows = await tx.select().from(users).where(eq(users.id, input.approverId)).limit(1);
      const approver = approverRows[0];
      if (!approver || !['ADMIN', 'REVIEWER'].includes(approver.role) || approver.status === 'SUSPENDED') throw new Error('APPROVER_NOT_AUTHORIZED');
      const previous = await tx.select().from(caseApprovals).where(and(eq(caseApprovals.caseId, input.caseId), eq(caseApprovals.decisionVersion, input.expectedVersion))).limit(10);
      if (previous.some((approval: any) => approval.approverId === input.approverId)) throw new Error('DUPLICATE_APPROVAL');
      if (!/^0x[0-9a-fA-F]{130}$/.test(input.signatureRef)) throw new Error('DISPUTE_SIGNATURE_INVALID');
      let recovered: string;
      try { recovered = verifyMessage(getBytes(input.decisionDigest), input.signatureRef); } catch { throw new Error('DISPUTE_SIGNATURE_INVALID'); }
      if (recovered.toLowerCase() !== input.signerWallet.toLowerCase()) throw new Error('DISPUTE_SIGNER_MISMATCH');
      await tx.insert(caseApprovals).values({ caseId: input.caseId, decisionVersion: input.expectedVersion, approverId: input.approverId, signerWallet: input.signerWallet.toLowerCase(), decisionDigest: input.decisionDigest, signatureRef: input.signatureRef, releaseToBuyer: input.releaseToBuyer });
      const approvals = [...previous, { ...input, releaseToBuyer: input.releaseToBuyer }];
      if (approvals.length < 2) return { case: dispute, approvalCount: approvals.length, resolved: false, intent: null };
      if (approvals.some((approval: any) => Boolean(approval.releaseToBuyer) !== input.releaseToBuyer)) throw new Error('CONFLICTING_APPROVALS');
      if (approvals.some((approval: any) => approval.decisionDigest !== input.decisionDigest)) throw new Error('CONFLICTING_DECISION_DIGEST');
      const updated = await tx.update(cases).set({ status: 'SETTLEMENT_PENDING', decisionVersion: sql`${cases.decisionVersion} + 1` }).where(and(eq(cases.id, input.caseId), eq(cases.decisionVersion, input.expectedVersion))).returning();
      if (!updated[0]) throw new Error('STALE_CASE_VERSION');
      let intent: any = null;
      if (dispute.orderId) {
        const orderRows = await tx.select().from(orders).where(eq(orders.id, dispute.orderId)).limit(1); const order = orderRows[0];
        if (!order) throw new Error('DISPUTE_ORDER_NOT_FOUND');
        if (input.releaseToBuyer && order.chainState !== 'PAYMENT_MARKED') throw new Error('RELEASE_REQUIRES_PAYMENT_MARKED');
        const action = input.releaseToBuyer ? 'DISPUTE_RELEASE' : 'DISPUTE_REFUND';
        const status = !input.releaseToBuyer && order.chainState === 'PAYMENT_MARKED' ? 'MANUAL_REVIEW' : 'PENDING';
        if (input.releaseToBuyer) await tx.update(orders).set({ chainState: 'RELEASE_PENDING', stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.id, order.id), eq(orders.chainState, 'PAYMENT_MARKED')));
        if (!input.releaseToBuyer && order.chainState !== 'PAYMENT_MARKED') await tx.update(orders).set({ chainState: 'REFUND_PENDING', stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(eq(orders.id, order.id));
        const payloadHash = `0x${createHash('sha256').update(JSON.stringify({ caseId: input.caseId, orderId: order.id, action, approvalVersion: input.expectedVersion })).digest('hex')}`;
        const payload = { caseId: input.caseId, orderId: order.id, action, releaseToBuyer: input.releaseToBuyer, decisionDigest: input.decisionDigest, approvals: approvals.map((approval: any) => ({ approverId: approval.approverId, signerWallet: approval.signerWallet, signatureRef: approval.signatureRef })) };
        const intents = await tx.insert(txIntents).values({ actorId: input.approverId, action, orderId: order.id, payloadHash, payload, status, signerRef: null, txHashes: [] }).returning(); intent = intents[0] ?? null;
      }
      return { case: updated[0], approvalCount: approvals.length, resolved: true, intent };
    });
  }
}

export class NegotiationRepository {
  constructor(private readonly db: Database) {}
  async byId(id: string) { const rows = await this.db.select().from(negotiations).where(eq(negotiations.id, id)).limit(1); return rows[0] ?? null; }
  async forActor(userId: string) { return this.db.select().from(negotiations).where(or(eq(negotiations.buyerId, userId), eq(negotiations.sellerId, userId))).orderBy(desc(negotiations.createdAt)); }
  async create(input: typeof negotiations.$inferInsert) { const rows = await this.db.insert(negotiations).values(input).returning(); return rows[0]; }
  async offers(negotiationId: string) { return this.db.select().from(offers).where(eq(offers.negotiationId, negotiationId)).orderBy(desc(offers.version)); }
  async offerById(id: string) { const rows = await this.db.select().from(offers).where(eq(offers.id, id)).limit(1); return rows[0] ?? null; }
  async addOffer(input: typeof offers.$inferInsert) { const rows = await this.db.insert(offers).values(input).returning(); return rows[0]; }
  async accept(id: string, expectedVersion: number, offerId: string) { const rows = await this.db.update(negotiations).set({ status: 'ACCEPTED', acceptedOfferId: offerId, version: sql`${negotiations.version} + 1` }).where(and(eq(negotiations.id, id), eq(negotiations.version, expectedVersion), eq(negotiations.status, 'OPEN'))).returning(); if (!rows[0]) throw new Error('STALE_NEGOTIATION_VERSION'); return rows[0]; }
}

export class OrderRepository {
  constructor(private readonly db: Database) {}
  async byId(id: string) { const rows = await this.db.select().from(orders).where(or(eq(orders.id, id), eq(orders.orderId, id))).limit(1); return rows[0] ?? null; }
  async forActor(userId: string) { return this.db.select({ order: orders }).from(orders).innerJoin(wallets, or(eq(orders.buyerWalletId, wallets.id), eq(orders.sellerWalletId, wallets.id))).where(eq(wallets.userId, userId)).orderBy(desc(orders.createdAt)); }
  async create(input: any) { const rows = await this.db.insert(orders).values(input).returning(); return rows[0]; }
  async transition(id: string, expectedVersion: number, from: string[], to: string) { const rows = await this.db.update(orders).set({ chainState: to, stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.id, id), eq(orders.stateVersion, expectedVersion), inArray(orders.chainState, from))).returning(); if (!rows[0]) throw new Error('STALE_OR_INVALID_ORDER_STATE'); return rows[0]; }
  async expireDue(now = new Date()) { return this.db.transaction(async (tx: Database) => { const due = await tx.select({ order: orders, offer: offers, negotiation: negotiations }).from(orders).innerJoin(offers, eq(orders.offerId, offers.id)).innerJoin(negotiations, eq(offers.negotiationId, negotiations.id)).where(and(inArray(orders.chainState, ['PENDING', 'LOCKED']), sql`${orders.deadline} IS NOT NULL AND ${orders.deadline} <= ${now}`)); const expired = []; for (const row of due) { const changed = await new OrderRepository(tx).transition(row.order.id, row.order.stateVersion, ['PENDING', 'LOCKED'], 'EXPIRY_PENDING'); const payload = { orderId: row.order.orderId, listingId: row.negotiation.listingId, amountRaw: row.order.netRaw.toString() }; const payloadHash = `0x${createHash('sha256').update(JSON.stringify({ action: 'EXPIRE_ORDER', payload })).digest('hex')}`; await tx.insert(txIntents).values({ action: 'EXPIRE_ORDER', orderId: row.order.id, payloadHash, payload, status: 'PENDING', txHashes: [] }); expired.push(changed); } return expired; }); }
  async createReserved(listingId: string, amount: bigint, input: any) { return this.db.transaction(async (tx: Database) => { await new ListingRepository(tx).reserve(listingId, amount); return new OrderRepository(tx).create(input); }); }
  async transitionAndRestore(id: string, listingId: string, amount: bigint, expectedVersion: number, from: string[], to: string) { return this.db.transaction(async (tx: Database) => { const transitioned = await new OrderRepository(tx).transition(id, expectedVersion, from, to); await new ListingRepository(tx).restore(listingId, amount); return transitioned; }); }
  async createIntent(input: typeof txIntents.$inferInsert) { const rows = await this.db.insert(txIntents).values(input).returning(); return rows[0]; }
  async requestChainAction(id: string, expectedVersion: number, from: string[], pendingState: string, action: string, payload: Record<string, unknown>) {
    return this.db.transaction(async (tx: Database) => {
      const found = await tx.select().from(orders).where(eq(orders.id, id)).limit(1);
      const current = found[0];
      if (!current || current.stateVersion !== expectedVersion || !from.includes(current.chainState)) throw new Error('STALE_OR_INVALID_ORDER_STATE');
      const changed = await tx.update(orders).set({ chainState: pendingState, stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.id, id), eq(orders.stateVersion, expectedVersion), inArray(orders.chainState, from))).returning();
      if (!changed[0]) throw new Error('STALE_OR_INVALID_ORDER_STATE');
      const payloadHash = `0x${createHash('sha256').update(JSON.stringify({ orderId: id, action, payload })).digest('hex')}`;
      const intent = await tx.insert(txIntents).values({ action, orderId: id, payloadHash, payload, status: 'PENDING', txHashes: [] }).returning();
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
}

export class OutboxRepository {
  constructor(private readonly db: Database) {}
  async claim(leaseMs = 30_000) { const result = await this.db.execute(sql`WITH candidates AS (SELECT event_id FROM outbox WHERE ((state = 'PENDING' AND next_run_at <= now()) OR (state = 'PROCESSING' AND lease_until IS NOT NULL AND lease_until <= now())) ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 100) UPDATE outbox SET state = 'PROCESSING', lease_until = now() + (${leaseMs} * interval '1 millisecond'), attempts = attempts + 1 WHERE event_id IN (SELECT event_id FROM candidates) RETURNING *`); return result.rows ?? []; }
  async markPublished(eventId: string) { await this.db.update(outbox).set({ state: 'PUBLISHED', leaseUntil: null }).where(eq(outbox.eventId, eventId)); }
  async markFailed(eventId: string, nextRunAt: Date, dead = false) { await this.db.update(outbox).set({ state: dead ? 'DEAD' : 'PENDING', nextRunAt, leaseUntil: null }).where(eq(outbox.eventId, eventId)); }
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
  async saveCheckpoint(input: any) { const rows = await this.db.insert(chainCheckpoints).values(input).onConflictDoUpdate({ target: [chainCheckpoints.chainId, chainCheckpoints.profile, chainCheckpoints.blockNumber], set: { blockHash: input.blockHash, parentHash: input.parentHash, scanCursor: input.scanCursor, finalized: input.finalized } }).returning(); return rows[0]; }
  async insertEvent(input: typeof chainEvents.$inferInsert) { const rows = await this.db.insert(chainEvents).values(input).onConflictDoNothing().returning(); return rows[0] ?? null; }
  async insertEventAndReconcile(input: typeof chainEvents.$inferInsert) { return this.db.transaction(async (tx: Database) => { const repo = new ChainRepository(tx); const inserted = await repo.insertEvent(input); const event = input as typeof input & { orderId?: string }; if (inserted) { if (event.orderId) await repo.reconcileOrderWithin(tx, event.orderId, input.eventName); await repo.appendLedger(tx, inserted.id, input.transactionHash, input.eventName, input.payload as Record<string, unknown>); } return inserted; }); }
  async markNonCanonical(chainId: number, profile: string, fromBlock: bigint) { await this.db.update(chainEvents).set({ canonical: false }).where(and(eq(chainEvents.chainId, chainId), eq(chainEvents.profile, profile), sql`${chainEvents.blockNumber} >= ${fromBlock}`)); }
  private async appendLedger(db: Database, chainEventId: string, transactionHash: string, eventName: string, payload: Record<string, unknown>) {
    const amount = (value: unknown) => typeof value === 'bigint' ? value : BigInt(String(value ?? 0));
    const asset = String(payload.asset ?? '0x0000000000000000000000000000000000000000').toLowerCase();
    const lines: Array<{ account: string; signedRaw: bigint }> = [];
    if (eventName === 'Deposit') { const value = amount(payload.amount); lines.push({ account: `wallet:${String(payload.account).toLowerCase()}`, signedRaw: value }, { account: 'escrow:available', signedRaw: -value }); }
    if (eventName === 'Withdrawal') { const value = amount(payload.amount); lines.push({ account: `escrow:available`, signedRaw: value }, { account: `wallet:${String(payload.recipient).toLowerCase()}`, signedRaw: -value }); }
    if (eventName === 'Released') { const net = amount(payload.netAmount); const fee = amount(payload.feeAmount); lines.push({ account: 'escrow:locked', signedRaw: -(net + fee) }, { account: `wallet:${String(payload.buyer).toLowerCase()}`, signedRaw: net }, { account: `treasury:${String(payload.treasury).toLowerCase()}`, signedRaw: fee }); }
    if (!lines.length || lines.reduce((sum, line) => sum + line.signedRaw, 0n) !== 0n) return;
    const journalId = `${transactionHash}:${eventName}`;
    await db.insert(ledgerEntries).values(lines.map((line, index) => ({ chainEventId, journalId, line: index, account: line.account, asset, signedRaw: line.signedRaw })));
  }
  private async reconcileOrderWithin(db: Database, orderId: string, eventName: string) {
    const state: Record<string, string> = { OrderLocked: 'LOCKED', PaymentMarked: 'PAYMENT_MARKED', Released: 'RELEASED', OrderCancelled: 'CANCELLED', OrderExpired: 'EXPIRED', DisputeOpened: 'DISPUTED' };
    const next = state[eventName];
    if (!next) return null;
    const tx = db;
      const found = await tx.select().from(orders).where(eq(orders.orderId, orderId)).limit(1);
      const current = found[0];
      if (!current || current.chainState === next) return null;
      const rows = await tx.update(orders).set({ chainState: next, stateVersion: sql`${orders.stateVersion} + 1`, updatedAt: new Date() }).where(and(eq(orders.orderId, orderId), ne(orders.chainState, next))).returning();
      const updated = rows[0];
      if (!updated) return null;
      if (eventName === 'OrderCancelled' || eventName === 'OrderExpired') {
        const offerRows = await tx.select({ negotiation: negotiations }).from(offers).innerJoin(negotiations, eq(offers.negotiationId, negotiations.id)).where(eq(offers.id, updated.offerId)).limit(1);
        const negotiation = offerRows[0]?.negotiation;
        if (negotiation) await new ListingRepository(tx).restore(negotiation.listingId, updated.netRaw);
      }
      return updated;
  }
  async reconcileOrder(orderId: string, eventName: string) { return this.db.transaction(async (tx: Database) => this.reconcileOrderWithin(tx, orderId, eventName)); }
}

export class FeeRepository {
  constructor(private readonly db: Database) {}
  async proposals() { return this.db.select().from(feeProposals).orderBy(desc(feeProposals.createdAt)); }
  async create(input: any) { if (!Number.isInteger(input.requestedRateBps) || input.requestedRateBps < 20 || input.requestedRateBps > 200) throw new Error('FEE_RATE_OUT_OF_BOUNDS'); const rows = await this.db.insert(feeProposals).values(input).returning(); return rows[0]; }
  async decide(id: string, status: string, approvalRef: string) { const rows = await this.db.update(feeProposals).set({ status, approvalRef }).where(eq(feeProposals.id, id)).returning(); if (!rows[0]) throw new Error('FEE_PROPOSAL_NOT_FOUND'); return rows[0]; }
}
