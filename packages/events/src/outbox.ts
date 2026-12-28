export type OutboxEvent = { eventId: string; type: string; aggregateId: string; payload: Record<string, unknown>; attempts: number; nextRunAt: number; status: 'PENDING'|'PUBLISHED'|'DEAD'; };
export function retryDelay(attempt: number, baseMs = 1000, maxMs = 300_000) { return Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 8)); }
export function deadLetter(event: OutboxEvent, maxAttempts = 8): OutboxEvent { return event.attempts >= maxAttempts ? { ...event, status: 'DEAD' } : { ...event, status: 'PENDING', nextRunAt: Date.now() + retryDelay(event.attempts), attempts: event.attempts + 1 }; }
