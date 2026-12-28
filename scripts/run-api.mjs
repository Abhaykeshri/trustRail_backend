/* global process */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { resolve } from 'node:path';

if (existsSync(resolve(process.cwd(), '.env'))) loadEnvFile(resolve(process.cwd(), '.env'));
const port = Number(process.env.PORT || 3000);
const child = spawn(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'start', 'apps/api', '-p', String(port)], { stdio: 'inherit', env: process.env, windowsHide: true });
const stop = () => { if (!child.killed) child.kill('SIGTERM'); };
process.once('SIGINT', stop); process.once('SIGTERM', stop);
child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
