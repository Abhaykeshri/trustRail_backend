import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const source = readFileSync(resolve(process.cwd(), 'packages/chain/src/persistent-indexer.ts'), 'utf8');

describe('persistent indexer scan range contract', () => {
  it('does not report an inverted range when the finalized head has not advanced', () => {
    expect(source).toContain('if (from > finalized) return { fromBlock: finalized, toBlock: finalized, events: 0, reorg };');
    expect(source).not.toContain('if (from > finalized) return { fromBlock: from, toBlock: finalized');
  });

  it('keeps negative-finalized startup ranges non-inverted', () => {
    expect(source).toContain('if (finalized < 0n) return { fromBlock: finalized, toBlock: finalized, events: 0, reorg: false };');
  });
});
