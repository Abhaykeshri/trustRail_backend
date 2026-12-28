/* global process */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export const SERVICE_NAMES = Object.freeze(['API', 'WORKER', 'INDEXER']);

export function parseSupervisorMode(argv = []) {
  return argv.includes('--dev') ? 'development' : 'production';
}

export function serviceSpecs({ mode, nodePath = process.execPath, nextPath = resolve('node_modules/next/dist/bin/next'), tsxPath = resolve('node_modules/tsx/dist/cli.mjs'), port = 3000 } = {}) {
  const development = mode === 'development';
  return [
    { name: 'API', command: nodePath, args: [nextPath, development ? 'dev' : 'start', 'apps/api', '-p', String(port)], required: true, readiness: 'http' },
    { name: 'WORKER', command: nodePath, args: development ? [tsxPath, 'apps/workers/src/main.ts'] : ['dist/apps/workers/src/main.js'], required: true, readiness: 'process' },
    { name: 'INDEXER', command: nodePath, args: development ? [tsxPath, 'apps/indexer/src/main.ts'] : ['dist/apps/indexer/src/main.js'], required: true, readiness: 'process' },
  ];
}

export function missingProductionArtifacts(specs, root = process.cwd()) {
  return specs.filter((spec) => spec.args[0].startsWith('dist/')).filter((spec) => !existsSync(resolve(root, spec.args[0]))).map((spec) => spec.args[0]);
}

export function prefixLines(name, chunk, state = { remainder: '' }) {
  const lines = `${state.remainder}${String(chunk)}`.split(/\r?\n/);
  state.remainder = lines.pop() ?? '';
  return lines.filter(Boolean).map((line) => `[${name}] ${line}`);
}
