import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { randomUUID } from 'node:crypto';
import { loadEnvironment } from '@trustrail/config';
import { createPrivyVerifier } from '@trustrail/auth/privy';
import { createDatabase, UserRepository } from '@trustrail/db';
import { requireStepUp } from '@trustrail/operations/operations';
import { ADMIN_BOOTSTRAP_CONFIRMATION, parseAdminBootstrapArgs } from '@trustrail/operations/admin-bootstrap';

async function readMfaCode() {
  if (!input.isTTY || !input.setRawMode) {
    const fallback = createInterface({ input, output });
    try { return await fallback.question('Enter the current admin MFA code: '); } finally { fallback.close(); }
  }
  output.write('Enter the current admin MFA code: ');
  input.setRawMode(true);
  input.resume();
  return await new Promise<string>((resolve, reject) => {
    let value = '';
    const onData = (chunk: Buffer) => {
      const key = chunk.toString();
      if (key === '\u0003') { cleanup(); reject(new Error('BOOTSTRAP_CANCELLED')); return; }
      if (key === '\r' || key === '\n') { cleanup(); output.write('\n'); resolve(value); return; }
      if (key === '\u007f') { value = value.slice(0, -1); return; }
      if (/^[0-9]$/.test(key)) value += key;
    };
    const cleanup = () => { input.setRawMode?.(false); input.off('data', onData); };
    input.on('data', onData);
  });
}

async function main() {
  const { privyUserId } = parseAdminBootstrapArgs(process.argv.slice(2));
  const env = loadEnvironment();
  if (!env.PRIVY_APP_ID || !env.PRIVY_APP_SECRET) throw new Error('PRIVY_CREDENTIALS_REQUIRED');
  if (!env.ADMIN_MFA_SECRET) throw new Error('STEP_UP_NOT_CONFIGURED');
  const readline = createInterface({ input, output });
  const typed = await readline.question(`Type ${ADMIN_BOOTSTRAP_CONFIRMATION} to continue: `);
  readline.close();
  if (typed !== ADMIN_BOOTSTRAP_CONFIRMATION) throw new Error('EXPLICIT_BOOTSTRAP_CONFIRMATION_REQUIRED');

  const verifier = createPrivyVerifier(env.PRIVY_APP_ID, env.PRIVY_APP_SECRET);
  const privyUser = await verifier.getUser?.(privyUserId);
  if (!privyUser) throw new Error('PRIVY_USER_NOT_FOUND');
  const { db, pool } = createDatabase();
  try {
    const repository = new UserRepository(db);
    const user = await repository.byPrivySubject(privyUserId);
    if (!user) throw new Error('POSTGRES_USER_NOT_FOUND');
    const mfaCode = await readMfaCode();
    requireStepUp(true, mfaCode, env.ADMIN_MFA_SECRET, `admin-bootstrap:${privyUserId}`);
    const result = await repository.bootstrapAdmin(user.id, `admin-bootstrap:${randomUUID()}`);
    console.log(JSON.stringify({ adminBootstrap: result.changed ? 'APPLIED' : 'ALREADY_COMPLETE', userId: result.user.id, role: result.user.role, status: result.user.status }));
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  const reason = error instanceof Error ? error.message : 'ADMIN_BOOTSTRAP_FAILED';
  console.error(JSON.stringify({ adminBootstrap: 'BLOCKED', reason }));
  process.exitCode = 1;
}
