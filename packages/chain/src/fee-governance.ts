import { createHash } from 'node:crypto';
import { Interface } from 'ethers';
import type { Environment } from '@trustrail/config';
import artifact from '../../../contracts/abi/EscrowManager.json' with { type: 'json' };
const escrowAbi = artifact.abi as readonly unknown[];

export function prepareFeeGovernance(rateBps: number, env: Pick<Environment, 'CHAIN_ID' | 'SEPOLIA_PROXY' | 'SEPOLIA_TIMELOCK' | 'EXPECTED_TIMELOCK_DELAY_SECONDS' | 'EXPECTED_MAX_FEE_BPS'>) {
  if (env.CHAIN_ID !== 11155111) throw new Error('FEE_GOVERNANCE_SEPOLIA_ONLY');
  if (!Number.isInteger(rateBps) || rateBps < 20 || rateBps > env.EXPECTED_MAX_FEE_BPS) throw new Error('FEE_RATE_OUT_OF_BOUNDS');
  const data = new Interface(escrowAbi as any).encodeFunctionData('setFeeBps', [rateBps]);
  const operationId = `0x${createHash('sha256').update(`${env.SEPOLIA_PROXY}:setFeeBps:${rateBps}:${data}`).digest('hex')}`;
  return { target: env.SEPOLIA_PROXY, value: '0', data, timelock: env.SEPOLIA_TIMELOCK, delaySeconds: env.EXPECTED_TIMELOCK_DELAY_SECONDS, operationId, broadcast: 'DISABLED' as const };
}
