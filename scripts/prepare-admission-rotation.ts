import { Contract, Interface, JsonRpcProvider, ZeroAddress, ZeroHash, getAddress, keccak256, toUtf8Bytes } from 'ethers';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { loadEnvironment } from '@trustrail/config';
import artifact from '../contracts/abi/EscrowManager.json' with { type: 'json' };

const SAFE_ABI = [
  'function getThreshold() view returns (uint256)',
  'function getOwners() view returns (address[])',
  'function nonce() view returns (uint256)',
  'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)'
];
const TIMELOCK_ABI = [
  'function getMinDelay() view returns (uint256)',
  'function PROPOSER_ROLE() view returns (bytes32)',
  'function EXECUTOR_ROLE() view returns (bytes32)',
  'function hasRole(bytes32,address) view returns (bool)',
  'function hashOperationBatch(address[],uint256[],bytes[],bytes32,bytes32) view returns (bytes32)',
  'function scheduleBatch(address[],uint256[],bytes[],bytes32,bytes32,uint256)',
  'function executeBatch(address[],uint256[],bytes[],bytes32,bytes32)'
];

const env = loadEnvironment();
const newAddressText = process.env.NEW_ADMISSION_ADDRESS;
if (!newAddressText) throw new Error('NEW_ADMISSION_ADDRESS_REQUIRED');
const newAddress = getAddress(newAddressText);
const provider = new JsonRpcProvider(env.SEPOLIA_RPC_URL, env.CHAIN_ID, { staticNetwork: true });
const proxy = new Contract(env.SEPOLIA_PROXY, artifact.abi, provider);
const safe = new Contract(env.SEPOLIA_MULTISIG, SAFE_ABI, provider);
const timelock = new Contract(env.SEPOLIA_TIMELOCK, TIMELOCK_ABI, provider);

const role = await proxy.ADMISSION_ROLE();
const startBlock = Number(env.CHAIN_START_BLOCK || '0');
const head = await provider.getBlockNumber();
const grants = await proxy.queryFilter(proxy.filters.RoleGranted(role), startBlock, head);
const revokes = await proxy.queryFilter(proxy.filters.RoleRevoked(role), startBlock, head);
const active = new Map<string, string>();
for (const event of grants) { const account = getAddress(String((event as any).args?.account)); active.set(account, event.transactionHash); }
for (const event of revokes) active.delete(getAddress(String((event as any).args?.account)));
if (active.size !== 1) throw new Error(`EXPECTED_ONE_ACTIVE_ADMISSION_SIGNER_${active.size}`);
const oldAddress = [...active.keys()][0];
if (oldAddress === newAddress) throw new Error('NEW_ADMISSION_ADDRESS_EQUALS_CURRENT');

const escrow = new Interface(artifact.abi);
const grantData = escrow.encodeFunctionData('grantRole', [role, newAddress]);
const revokeData = escrow.encodeFunctionData('revokeRole', [role, oldAddress]);
const targets = [env.SEPOLIA_PROXY, env.SEPOLIA_PROXY];
const values = [0n, 0n];
const payloads = [grantData, revokeData];
const predecessor = ZeroHash;
const salt = keccak256(toUtf8Bytes(`trustrail-admission-rotation:${oldAddress}:${newAddress}`));
const minDelay = BigInt(await timelock.getMinDelay());
const scheduleData = new Interface(TIMELOCK_ABI).encodeFunctionData('scheduleBatch', [targets, values, payloads, predecessor, salt, minDelay]);
const executeData = new Interface(TIMELOCK_ABI).encodeFunctionData('executeBatch', [targets, values, payloads, predecessor, salt]);
const operationId = await timelock.hashOperationBatch(targets, values, payloads, predecessor, salt);
const [threshold, owners, safeNonce, safeIsProposer, safeIsExecutor] = await Promise.all([
  safe.getThreshold(), safe.getOwners(), safe.nonce(),
  timelock.hasRole(await timelock.PROPOSER_ROLE(), env.SEPOLIA_MULTISIG),
  timelock.hasRole(await timelock.EXECUTOR_ROLE(), env.SEPOLIA_MULTISIG)
]);
const scheduleSafeHash = await safe.getTransactionHash(env.SEPOLIA_TIMELOCK, 0, scheduleData, 0, 0, 0, 0, ZeroAddress, ZeroAddress, safeNonce);
const executeSafeHash = await safe.getTransactionHash(env.SEPOLIA_TIMELOCK, 0, executeData, 0, 0, 0, 0, ZeroAddress, ZeroAddress, BigInt(safeNonce) + 1n);
let scheduleSimulation = 'PASS';
try { await provider.call({ to: env.SEPOLIA_TIMELOCK, from: env.SEPOLIA_MULTISIG, data: scheduleData }); } catch { scheduleSimulation = 'FAIL_OR_ALREADY_SCHEDULED'; }
if (scheduleSimulation !== 'PASS') throw new Error('SCHEDULE_BATCH_SIMULATION_FAILED');
let executeSimulation = 'EXPECTED_NOT_READY';
try { await provider.call({ to: env.SEPOLIA_TIMELOCK, from: env.SEPOLIA_MULTISIG, data: executeData }); executeSimulation = 'PASS_UNEXPECTEDLY_READY'; } catch { /* expected before Safe scheduling and 48-hour delay */ }

const builderFile = resolve(process.env.SAFE_BUILDER_OUTPUT || 'artifacts/governance/admission-rotation-schedule.safe.json');
const safeBuilderImport = {
  version: '1.0', chainId: String(env.CHAIN_ID), createdAt: new Date().toISOString(), meta: { name: 'TrustRail Admission signer rotation schedule', description: 'Read-only prepared Timelock scheduleBatch. Review and collect 2-of-3 Safe signatures; do not broadcast automatically.' },
  transactions: [{ to: env.SEPOLIA_TIMELOCK, value: '0', data: scheduleData, contractMethod: { inputs: [
    { internalType: 'address[]', name: 'targets', type: 'address[]' }, { internalType: 'uint256[]', name: 'values', type: 'uint256[]' }, { internalType: 'bytes[]', name: 'payloads', type: 'bytes[]' }, { internalType: 'bytes32', name: 'predecessor', type: 'bytes32' }, { internalType: 'bytes32', name: 'salt', type: 'bytes32' }, { internalType: 'uint256', name: 'delay', type: 'uint256' }
  ], name: 'scheduleBatch', payable: false }, contractInputsValues: { targets: JSON.stringify(targets), values: JSON.stringify(['0', '0']), payloads: JSON.stringify(payloads), predecessor, salt, delay: minDelay.toString() } }]
};
await mkdir(dirname(builderFile), { recursive: true });
await writeFile(builderFile, `${JSON.stringify(safeBuilderImport, null, 2)}\n`, 'utf8');

console.log(JSON.stringify({
  broadcast: 'DISABLED', chainId: env.CHAIN_ID, proxy: env.SEPOLIA_PROXY, timelock: env.SEPOLIA_TIMELOCK,
  admissionRole: role, currentSigner: oldAddress, newSigner: newAddress,
  safe: { threshold: Number(threshold), owners: owners.length, nonce: Number(safeNonce), safeTransactionHashes: { schedule: scheduleSafeHash, execute: executeSafeHash }, safeIsProposer, safeIsExecutor },
  governance: { minDelaySeconds: minDelay.toString(), operationId, predecessor, salt },
  calls: { grantRole: grantData, revokeRole: revokeData, scheduleBatch: scheduleData, executeBatch: executeData },
  safeBuilderFile: builderFile,
  simulation: { scheduleFromSafe: scheduleSimulation, executeBeforeDelay: executeSimulation },
  atomicity: 'grantRole and revokeRole execute atomically together in one Timelock executeBatch after the 48-hour delay; Safe approval and Timelock scheduling are separate governed steps.'
}, null, 2));
