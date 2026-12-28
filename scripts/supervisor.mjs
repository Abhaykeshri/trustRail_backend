/* global process, console, setTimeout, fetch */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { missingProductionArtifacts, parseSupervisorMode, prefixLines, serviceSpecs } from './supervisor-core.mjs';

try {
  if (existsSync(resolve(process.cwd(), '.env'))) loadEnvFile(resolve(process.cwd(), '.env'));
} catch (error) {
  console.error(`[SUPERVISOR] invalid environment file: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const mode = parseSupervisorMode(process.argv.slice(2));
async function validateEnvironment() {
  await new Promise((resolve, reject) => {
    const check = spawn(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), 'scripts/env-check.ts'], { stdio: 'inherit', env: process.env, windowsHide: true });
    check.on('error', reject);
    check.on('exit', (code) => code === 0 ? resolve() : reject(new Error(`env:check exited with ${code}`)));
  });
}

try { await validateEnvironment(); } catch (error) {
  console.error(`[SUPERVISOR] environment validation failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('[SUPERVISOR] PORT must be an integer between 1 and 65535');
  process.exit(1);
}
const specs = serviceSpecs({ mode, port });
const missing = mode === 'production' ? missingProductionArtifacts(specs) : [];
if (missing.length) {
  console.error(`[SUPERVISOR] missing production artifacts: ${missing.join(', ')}. Run pnpm build first.`);
  process.exit(1);
}

const children = new Map();
let shuttingDown = false;

function stopChild(child) {
  if (!child || child.killed) return;
  child.kill('SIGTERM');
  if (process.platform === 'win32' && child.pid) setTimeout(() => { if (!child.killed) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); }, 2500).unref();
}

async function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[SUPERVISOR] shutting down: ${reason}`);
  for (const child of children.values()) stopChild(child);
  const deadline = Date.now() + 5000;
  while (children.size && Date.now() < deadline) await delay(50);
  process.exitCode = exitCode;
}

function spawnService(spec) {
  const child = spawn(spec.command, spec.args, { cwd: process.cwd(), env: { ...process.env, NODE_ENV: mode === 'development' ? 'development' : (process.env.NODE_ENV || 'production') }, stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true });
  const stdoutState = { remainder: '' };
  const stderrState = { remainder: '' };
  child.stdout.on('data', (chunk) => prefixLines(spec.name, chunk, stdoutState).forEach((line) => process.stdout.write(`${line}\n`)));
  child.stderr.on('data', (chunk) => prefixLines(spec.name, chunk, stderrState).forEach((line) => process.stderr.write(`${line}\n`)));
  child.on('error', (error) => { console.error(`[${spec.name}] failed to start: ${error.message}`); void shutdown(`${spec.name} could not start`, 1); });
  child.on('exit', (code, signal) => { children.delete(spec.name); if (!shuttingDown) void shutdown(`${spec.name} exited (${signal || code})`, 1); });
  children.set(spec.name, child);
  console.log(`[SUPERVISOR] started ${spec.name}`);
}

async function waitForApi() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && !shuttingDown) {
    if (children.size < specs.length) throw new Error('a required service exited before API readiness');
    try { if ((await fetch(`http://127.0.0.1:${port}/api/health/ready`)).ok) return; } catch { /* still starting */ }
    await delay(500);
  }
  throw new Error('API readiness check timed out');
}

process.once('SIGINT', () => { void shutdown('SIGINT'); });
process.once('SIGTERM', () => { void shutdown('SIGTERM'); });
console.log(`[SUPERVISOR] starting TrustRail (${mode}) on port ${port}; broadcasting remains configuration-gated`);
for (const spec of specs) spawnService(spec);
try { await waitForApi(); console.log('[SUPERVISOR] all services started; API readiness passed'); } catch (error) { console.error(`[SUPERVISOR] readiness failed: ${error instanceof Error ? error.message : String(error)}`); await shutdown('critical readiness failure', 1); }
