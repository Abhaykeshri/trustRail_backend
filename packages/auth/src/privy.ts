import { PrivyClient } from '@privy-io/server-auth';
import type { PrivyVerifier } from '../../identity/src/identity';
export function createPrivyVerifier(appId: string, appSecret: string): PrivyVerifier {
  if (!appId || !appSecret) throw new Error('PRIVY_CREDENTIALS_REQUIRED');
  const client = new PrivyClient(appId, appSecret);
  return {
    async verifyAccessToken(token) {
      const claims = await client.verifyAuthToken(token);
      return { subject: claims.userId, appId, expiresAt: Number(claims.expiration ?? 0) };
    },
    async getUser(subject) {
      const user = await client.getUser(subject) as any;
      const wallet = user.wallet?.address ?? user.smartWallet?.address;
      return {
        email: user.email?.address,
        wallet: typeof wallet === 'string' ? wallet : undefined,
        walletChainType: user.wallet?.chainType ?? user.smartWallet?.smartWalletType
      };
    }
  };
}
