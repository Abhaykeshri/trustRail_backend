import { AbiCoder, Interface, keccak256, toUtf8Bytes } from 'ethers';
import { randomUUID } from 'node:crypto';
import type { Environment } from '@trustrail/config';
import artifact from '../../../contracts/abi/EscrowManager.json' with { type: 'json' };
const escrowAbi = artifact.abi as readonly unknown[];

export function prepareFeeGovernance(rateBps: number, env: Pick<Environment, 'CHAIN_ID' | 'SEPOLIA_PROXY' | 'SEPOLIA_TIMELOCK' | 'EXPECTED_TIMELOCK_DELAY_SECONDS' | 'EXPECTED_MAX_FEE_BPS'>, proposalSalt: string = randomUUID()) {
  if (env.CHAIN_ID !== 11155111) throw new Error('FEE_GOVERNANCE_SEPOLIA_ONLY');
  if (!Number.isInteger(rateBps) || rateBps < 20 || rateBps > env.EXPECTED_MAX_FEE_BPS) throw new Error('FEE_RATE_OUT_OF_BOUNDS');
  const data = new Interface(escrowAbi as any).encodeFunctionData('setFeeBps', [rateBps]);
  const targets = [env.SEPOLIA_PROXY]; const values = [0n]; const payloads = [data]; const predecessor = `0x${'00'.repeat(32)}`; const salt = keccak256(toUtf8Bytes(`trustrail-fee-v1|${env.SEPOLIA_PROXY}|${rateBps}|${proposalSalt}`));
  const operationId = keccak256(new AbiCoder().encode(['address[]', 'uint256[]', 'bytes[]', 'bytes32', 'bytes32'], [targets, values, payloads, predecessor, salt]));
  const timelock = new Interface(['function scheduleBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt,uint256 delay)', 'function executeBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt)']);
  const scheduleBatchData = timelock.encodeFunctionData('scheduleBatch', [targets, values, payloads, predecessor, salt, env.EXPECTED_TIMELOCK_DELAY_SECONDS]);
  const executeBatchData = timelock.encodeFunctionData('executeBatch', [targets, values, payloads, predecessor, salt]);
  return { target: env.SEPOLIA_PROXY, value: '0', data, timelock: env.SEPOLIA_TIMELOCK, delaySeconds: env.EXPECTED_TIMELOCK_DELAY_SECONDS, operationId, predecessor, salt, scheduleBatchData, executeBatchData, broadcast: 'DISABLED' as const };
}

/** Prepares (but never executes) the DEFAULT_ADMIN setAdmissionSigner call.
 * The stored signer is a separate contract value from ADMISSION_ROLE, so a
 * role rotation is incomplete unless this operation is approved and executed
 * through the configured Timelock/Safe governance path. */
export function prepareAdmissionSignerGovernance(newSigner: string, env: Pick<Environment, 'CHAIN_ID' | 'SEPOLIA_PROXY' | 'SEPOLIA_TIMELOCK' | 'EXPECTED_TIMELOCK_DELAY_SECONDS'>, proposalSalt: string = randomUUID()) {
  if (env.CHAIN_ID !== 11155111) throw new Error('ADMISSION_GOVERNANCE_SEPOLIA_ONLY');
  if (!/^0x[0-9a-fA-F]{40}$/.test(newSigner) || /^0x0{40}$/.test(newSigner)) throw new Error('ADMISSION_SIGNER_ADDRESS_INVALID');
  const data = new Interface(escrowAbi as any).encodeFunctionData('setAdmissionSigner', [newSigner]);
  const targets = [env.SEPOLIA_PROXY]; const values = [0n]; const payloads = [data]; const predecessor = `0x${'00'.repeat(32)}`;
  const salt = keccak256(toUtf8Bytes(`trustrail-admission-signer-v1|${env.SEPOLIA_PROXY}|${newSigner.toLowerCase()}|${proposalSalt}`));
  const operationId = keccak256(new AbiCoder().encode(['address[]', 'uint256[]', 'bytes[]', 'bytes32', 'bytes32'], [targets, values, payloads, predecessor, salt]));
  const timelock = new Interface(['function scheduleBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt,uint256 delay)', 'function executeBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt)']);
  return { target: env.SEPOLIA_PROXY, value: '0', data, newSigner, timelock: env.SEPOLIA_TIMELOCK, delaySeconds: env.EXPECTED_TIMELOCK_DELAY_SECONDS, operationId, predecessor, salt, scheduleBatchData: timelock.encodeFunctionData('scheduleBatch', [targets, values, payloads, predecessor, salt, env.EXPECTED_TIMELOCK_DELAY_SECONDS]), executeBatchData: timelock.encodeFunctionData('executeBatch', [targets, values, payloads, predecessor, salt]), broadcast: 'DISABLED' as const };
}
