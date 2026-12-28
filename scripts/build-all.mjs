/* global process, console */
import { spawn } from 'node:child_process';

const commands = [['build:api', 'build API'], ['build:worker', 'build worker'], ['build:indexer', 'build indexer'], ['build:migrate', 'build migration runtime']];
function run(script, label) { return new Promise((resolve, reject) => { const child = spawn(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', [script], { stdio: 'inherit', env: process.env, windowsHide: true }); child.on('error', reject); child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${label} failed (${signal || code})`))); }); }
for (const [script, label] of commands) { console.log(`[BUILD] ${label}`); await run(script, label); }
console.log('[BUILD] all backend services built');
