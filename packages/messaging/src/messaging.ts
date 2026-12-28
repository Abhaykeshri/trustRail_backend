import { createHash } from 'node:crypto';
export type Message = { id: string; threadId: string; senderId: string; clientMessageId: string; sequence: bigint; body: string; createdAt: string };
export function sanitizeMessage(body: string) { const clean = body.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim(); if (!clean || clean.length > 4000) throw new Error('MESSAGE_INVALID'); return clean; }
export function messageId(threadId: string, clientMessageId: string) { return createHash('sha256').update(`${threadId}:${clientMessageId}`).digest('hex'); }
export function appendMessage(previousSequence: bigint, input: Omit<Message,'id'|'sequence'|'body'> & { body: string }): Message { return { ...input, id: messageId(input.threadId, input.clientMessageId), sequence: previousSequence + BigInt(1), body: sanitizeMessage(input.body) }; }
