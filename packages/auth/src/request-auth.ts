import { createPrivyVerifier } from './privy';
import { loadEnvironment } from '@trustrail/config';
import { createDatabase, UserRepository } from '@trustrail/db';
import type { Actor } from '../../identity/src/identity';

export async function authenticateRequest(request: Request): Promise<Actor> {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) throw new Error('UNAUTHENTICATED');
  const env = loadEnvironment();
  const verifier = createPrivyVerifier(env.PRIVY_APP_ID, env.PRIVY_APP_SECRET);
  const claims = await verifier.verifyAccessToken(authorization.slice(7));
  const { db, pool } = createDatabase();
  try {
    const repository = new UserRepository(db);
    const user = await repository.byPrivySubject(claims.subject);
    if (!user) throw new Error('ACCOUNT_NOT_REGISTERED');
    return { userId: user.id, subject: user.privySubject, role: user.role as Actor['role'], status: user.status as Actor['status'], authVersion: user.authVersion };
  } finally { await pool.end(); }
}
