import type { Consumer, Producer } from 'kafkajs';
import { publish, type DomainEvent } from './index';

export interface InboxStore { claim(consumerName: string, eventId: string): Promise<boolean>; }
export type EventHandler = (event: DomainEvent) => Promise<void>;

/** Kafka runtime primitive: duplicate delivery is acknowledged, failures are sent to a DLQ. */
export async function runIdempotentConsumer(input: { consumer: Consumer; producer: Producer; topic: string; deadLetterTopic: string; consumerName: string; inbox: InboxStore; handler: EventHandler }) {
  await input.consumer.subscribe({ topic: input.topic, fromBeginning: false });
  await input.consumer.run({ eachMessage: async ({ message }) => {
    if (!message.value) return;
    let event: DomainEvent;
    try { event = JSON.parse(message.value.toString()) as DomainEvent; } catch { await input.producer.send({ topic: input.deadLetterTopic, messages: [{ value: message.value, headers: { 'error-code': 'INVALID_EVENT_JSON' } }] }); return; }
    if (!event.eventId || !(await input.inbox.claim(input.consumerName, event.eventId))) return;
    try { await input.handler(event); } catch (cause) {
      await publish(input.producer, input.deadLetterTopic, { ...event, eventType: 'DeadLettered', payload: { ...event.payload, error: cause instanceof Error ? cause.message : 'EVENT_HANDLER_FAILED' } });
    }
  } });
}
