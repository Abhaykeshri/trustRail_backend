import { describe, expect, it } from 'vitest';
import { missingProductionArtifacts, parseSupervisorMode, prefixLines, serviceSpecs } from '../scripts/supervisor-core.mjs';

describe('unified service supervisor', () => {
  it('selects development and production modes explicitly', () => {
    expect(parseSupervisorMode(['--dev'])).toBe('development');
    expect(parseSupervisorMode([])).toBe('production');
  });

  it('uses the configured API port and starts exactly one API, worker and indexer', () => {
    const specs = serviceSpecs({ mode: 'production', port: 4310, nodePath: 'node', nextPath: 'next' });
    expect(specs.map((spec) => spec.name)).toEqual(['API', 'WORKER', 'INDEXER']);
    expect(specs[0].args).toContain('4310');
    expect(specs[1].args).toEqual(['dist/apps/workers/src/main.js']);
    expect(specs[2].args).toEqual(['dist/apps/indexer/src/main.js']);
  });

  it('runs source entrypoints in development without duplicate service specs', () => {
    const specs = serviceSpecs({ mode: 'development', port: 4310, nodePath: 'node', nextPath: 'next', tsxPath: 'tsx-cli' });
    expect(specs).toHaveLength(3);
    expect(specs[1].args).toEqual(['tsx-cli', 'apps/workers/src/main.ts']);
    expect(specs[2].args).toEqual(['tsx-cli', 'apps/indexer/src/main.ts']);
  });

  it('detects missing production worker/indexer artifacts', () => {
    const specs = serviceSpecs({ mode: 'production', nodePath: 'node', nextPath: 'next' });
    expect(missingProductionArtifacts(specs, 'C:/path/that/does/not/exist')).toEqual([
      'dist/apps/workers/src/main.js',
      'dist/apps/indexer/src/main.js',
    ]);
  });

  it('prefixes complete log lines and preserves partial lines', () => {
    const state = { remainder: '' };
    expect(prefixLines('WORKER', 'started\npartial', state)).toEqual(['[WORKER] started']);
    expect(state.remainder).toBe('partial');
    expect(prefixLines('WORKER', ' line\n', state)).toEqual(['[WORKER] partial line']);
  });
});
