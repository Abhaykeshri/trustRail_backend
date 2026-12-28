import { createKafka, publish, type DomainEvent } from './index';
import { OutboxRepository, InboxRepository } from '@trustrail/db';
import { deadLetter } from './outbox';

export async function runOutboxPublisher(db: any, topic: string, signal: AbortSignal) {
  const producer = createKafka().producer(); await producer.connect(); const repository = new OutboxRepository(db);
  try { while (!signal.aborted) { const events = await repository.claim(); for (const item of events) { const event: DomainEvent = { eventId: item.eventId, eventType: item.eventType, aggregateId: item.aggregateId ?? undefined, occurredAt: item.createdAt.toISOString(), payload: item.payload as Record<string, unknown> }; try { await publish(producer, topic, event); await repository.markPublished(item.eventId); } catch { const next = deadLetter({ eventId: item.eventId, type: item.eventType, aggregateId: item.aggregateId ?? '', payload: event.payload, attempts: item.attempts, nextRunAt: Date.now(), status: 'PENDING' }); await repository.markFailed(item.eventId, new Date(next.nextRunAt), next.status === 'DEAD'); } } await new Promise((resolve) => setTimeout(resolve, 500)); } } finally { await producer.disconnect(); }
}

export async function runDomainConsumer(db: any, topic: string, groupId: string, deadLetterTopic: string, signal: AbortSignal, handler: (event: DomainEvent) => Promise<void>) {
  const kafka = createKafka(); const consumer = kafka.consumer({ groupId }); const producer = kafka.producer(); await consumer.connect(); await producer.connect(); const inbox = new InboxRepository(db);
  await consumer.subscribe({ topic, fromBeginning: false }); await consumer.run({ eachMessage: async ({ message }) => { if (signal.aborted || !message.value) return; let event: DomainEvent; try { event = JSON.parse(message.value.toString()) as DomainEvent; } catch { await producer.send({ topic: deadLetterTopic, messages: [{ value: message.value, headers: { 'error-code': 'INVALID_EVENT_JSON' } }] }); return; } if (!event.eventId || !(await inbox.claim(groupId, event.eventId))) return; try { await handler(event); } catch (error) { await publish(producer, deadLetterTopic, { ...event, eventType: 'DeadLettered', payload: { ...event.payload, error: error instanceof Error ? error.message : 'EVENT_HANDLER_FAILED' } }); } } });
  signal.addEventListener('abort', () => { void consumer.disconnect(); void producer.disconnect(); }, { once: true });
}
