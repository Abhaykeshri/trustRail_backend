import { createPrivyVerifier } from './privy';
import { loadEnvironment } from '@trustrail/config';
import { createDatabase, UserRepository } from '@trustrail/db';
import type { Actor } from '../../identity/src/identity';

export async function authenticateRequest(request: Request): Promise<Actor> {
  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) throw new Error('UNAUTHENTICATED');
  const env = loadEnvironment();
  const verifier = createPrivyVerifier(env.PRIVY_APP_ID, env.PRIVY_APP_SECRET);
  let claims: Awaited<ReturnType<typeof verifier.verifyAccessToken>>;
  try { claims = await verifier.verifyAccessToken(authorization.slice(7)); } catch { throw new Error('UNAUTHENTICATED'); }
  const { db, pool } = createDatabase();
  try {
    const repository = new UserRepository(db);
    const privyUser = verifier.getUser ? await verifier.getUser(claims.subject) : {};
    const user = await repository.ensurePrivyUser(claims.subject, null);
    if (privyUser.wallet && !/^0x[0-9a-fA-F]{40}$/.test(privyUser.wallet)) throw new Error('WALLET_ADDRESS_INVALID');
    if (privyUser.wallet) await repository.syncWallet(user.id, env.CHAIN_ID, privyUser.wallet, claims.subject);
    if (user.status === 'SUSPENDED') throw new Error('ACCOUNT_SUSPENDED');
    return { userId: user.id, subject: user.privySubject, role: user.role as Actor['role'], status: user.status as Actor['status'], authVersion: user.authVersion, wallet: privyUser.wallet?.toLowerCase() };
  } finally { await pool.end(); }
}
