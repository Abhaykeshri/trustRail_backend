import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(process.cwd(), 'packages/db/src/repositories.ts'), 'utf8');

describe('transactional outbox source contract', () => {
  it('covers every business mutation repository with an outbox event', () => {
    for (const method of ['createCase', 'createRevision', 'submit', 'scheduleMeeting', 'review', 'create(input: any)', 'updateOwned', 'reserve', 'restore', 'append(input: any)', 'markRead', 'updateStatus', 'addApproval', 'approveDispute', 'create(input: typeof negotiations', 'addOffer', 'accept', 'create(input: any)', 'createIntent']) {
      expect(source).toContain(method);
    }
    expect((source.match(/appendOutbox\(/g) ?? []).length).toBeGreaterThanOrEqual(20);
  });

  it('does not place secret-bearing fields in outbox payloads', () => {
    expect((source.match(/appendOutbox\(/g) ?? []).length).toBeGreaterThanOrEqual(20);
    const eventLines = source.split('\n').filter((line) => line.includes('appendOutbox(') && line.includes('payload'));
    expect(eventLines.every((line) => !/privateKey|password|secret|encryptedForm|signatureRef|approvalRef/i.test(line))).toBe(true);
  });

  it('uses the actual quoted Drizzle timestamp column in raw claim SQL', () => {
    expect(source).not.toContain('ORDER BY created_at');
    expect(source.match(/ORDER BY "createdAt"/g)?.length).toBe(2);
  });
});
