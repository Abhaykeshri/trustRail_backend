/* global process, console */
import { spawn } from 'node:child_process';

const commands = [['build:api', 'build API'], ['build:worker', 'build worker'], ['build:indexer', 'build indexer'], ['build:migrate', 'build migration runtime']];
function run(script, label) {
  return new Promise((resolve, reject) => {
    // Node 26 can reject direct .cmd spawning with EINVAL on Windows. Use
    // cmd.exe explicitly there; the script names come only from the fixed
    // allowlist above, so no user-controlled command text is interpolated.
    const command = process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : 'pnpm';
    const args = process.platform === 'win32'
      ? ['/d', '/s', '/c', `pnpm ${script}`]
      : [script];
    const child = spawn(command, args, {
      stdio: 'inherit',
      env: process.env,
      windowsHide: true,
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`${label} failed (${signal || code})`)));
  });
}
for (const [script, label] of commands) { console.log(`[BUILD] ${label}`); await run(script, label); }
console.log('[BUILD] all backend services built');
