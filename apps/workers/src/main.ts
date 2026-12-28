import { loadEnvironment } from '@trustrail/config';
import { createDatabase, notifications, orders, OrderRepository, CaseRepository, EvidenceRepository } from '@trustrail/db';
import { S3ObjectStore } from '@trustrail/infrastructure/secure-kyc';
import { runDomainConsumer, runOutboxPublisher, type DomainEvent } from '@trustrail/events';
import { eq } from 'drizzle-orm';
import { safeNotificationBody } from '@trustrail/operations/operations';
import { log } from '@trustrail/observability';

const env = loadEnvironment();
const { db, pool } = createDatabase();
const controller = new AbortController();
const stop = async () => { controller.abort(); await pool.end(); process.exit(0); };
process.once('SIGTERM', () => { void stop(); }); process.once('SIGINT', () => { void stop(); });
const topic = `${env.KAFKA_TOPIC_PREFIX}.domain-events`;
const dlq = `${env.KAFKA_TOPIC_PREFIX}.dead-letter`;
const handle = async (event: DomainEvent) => {
  if (event.eventType === 'NotificationRequested') { const payload = event.payload as { recipientId?: string; body?: string; sourceEventType?: string }; if (!payload.recipientId || !payload.body) throw new Error('NOTIFICATION_PAYLOAD_INVALID'); await db.insert(notifications).values({ recipientId: payload.recipientId, sourceEventId: event.eventId, sourceEventType: payload.sourceEventType ?? event.eventType, safeBody: safeNotificationBody(payload.body) }).onConflictDoNothing(); return; }
  if (event.eventType === 'OrderStateChanged') { const payload = event.payload as { orderId?: string; state?: string; expectedVersion?: number }; if (!payload.orderId || !payload.state || payload.expectedVersion === undefined) throw new Error('ORDER_EVENT_PAYLOAD_INVALID'); await db.update(orders).set({ chainState: payload.state, stateVersion: payload.expectedVersion + 1, updatedAt: new Date() }).where(eq(orders.id, payload.orderId)); return; }
  log('warn', 'unhandled domain event retained by inbox', { eventType: event.eventType, eventId: event.eventId });
};
log('info', 'worker starting', { topic, deadLetterTopic: dlq, broadcastsEnabled: false });
const expiryTimer = setInterval(() => { void new OrderRepository(db).expireDue().then((expired) => { if (expired.length) log('info', 'expired orders restored inventory', { count: expired.length }); }).catch((error) => log('error', 'order expiry sweep failed', { error: error instanceof Error ? error.message : 'UNKNOWN' })); void new CaseRepository(db).advanceEscalations().then((changed) => { if (changed.length) log('info', 'dispute escalation clock advanced', { count: changed.length }); }).catch((error) => log('error', 'dispute escalation sweep failed', { error: error instanceof Error ? error.message : 'UNKNOWN' })); void (async () => { const env = loadEnvironment(); if (env.APP_ENV === 'production' || !env.KYC_DEV_ENCRYPTION_KEY || !env.OBJECT_STORAGE_BUCKET) return; const evidence = new EvidenceRepository(db); const store = new S3ObjectStore(env); for (const item of await evidence.expired()) { await store.delete(item.objectKey); await evidence.markDeleted(item.id); } })().catch((error) => log('error', 'evidence retention sweep failed', { error: error instanceof Error ? error.message : 'UNKNOWN' })); }, 15_000);
controller.signal.addEventListener('abort', () => clearInterval(expiryTimer), { once: true });
await Promise.all([runOutboxPublisher(db, topic, controller.signal), runDomainConsumer(db, topic, `${env.KAFKA_GROUP_PREFIX}.backend-worker`, dlq, controller.signal, handle)]);
