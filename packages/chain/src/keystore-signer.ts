import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { Contract, Interface, JsonRpcProvider, Transaction, Wallet, keccak256, type HDNodeWallet, type TransactionRequest } from 'ethers';
import { loadEnvironment, type Environment } from '@trustrail/config';
import { escrowAbi } from './index';
import { readAdmissionChainConfig } from './admission-config';

const SEPOLIA_CHAIN_ID = 11155111;
const ROLE_CONFIG: Record<'ADMISSION' | 'ADMISSION_ROLE' | 'RELAYER', { reference: 'ADMISSION_SIGNER_REF' | 'ADMISSION_ROLE_SIGNER_REF' | 'RELAYER_SIGNER_REF'; password: 'ADMISSION_SIGNER_PASSWORD' | 'ADMISSION_ROLE_SIGNER_PASSWORD' | 'RELAYER_SIGNER_PASSWORD'; privateKey: 'ADMISSION_PRIVATE_KEY' | 'ADMISSION_ROLE_PRIVATE_KEY' | 'RELAYER_PRIVATE_KEY' }> = {
  ADMISSION: { reference: 'ADMISSION_SIGNER_REF', password: 'ADMISSION_SIGNER_PASSWORD', privateKey: 'ADMISSION_PRIVATE_KEY' },
  ADMISSION_ROLE: { reference: 'ADMISSION_ROLE_SIGNER_REF', password: 'ADMISSION_ROLE_SIGNER_PASSWORD', privateKey: 'ADMISSION_ROLE_PRIVATE_KEY' },
  RELAYER: { reference: 'RELAYER_SIGNER_REF', password: 'RELAYER_SIGNER_PASSWORD', privateKey: 'RELAYER_PRIVATE_KEY' }
};
// These functions are callable by the relayer only where the contract uses
// participant signatures or a role check. Participant-caller functions stay
// user-signed and are never accepted by the automated relayer.
const RELAYER_FUNCTIONS = new Set(['lockOrder', 'expireOrder', 'releaseOrder', 'resolveDispute']);
const GOVERNANCE_ROLE_NAMES = ['DEFAULT_ADMIN_ROLE', 'GUARDIAN_ROLE', 'DISPUTE_ROLE', 'UPGRADER_ROLE'] as const;
const SAFE_ABI = ['function getOwners() view returns (address[])'];
const EIP712_TYPES = {
  AdmissionPermit: [
    { name: 'orderId', type: 'bytes32' }, { name: 'quoteHash', type: 'bytes32' }, { name: 'wallet', type: 'address' },
    { name: 'counterparty', type: 'address' }, { name: 'asset', type: 'address' }, { name: 'netAmount', type: 'uint256' },
    { name: 'feeBps', type: 'uint256' }, { name: 'policyVersion', type: 'uint256' }, { name: 'epoch', type: 'uint256' },
    { name: 'nonce', type: 'uint256' }, { name: 'validUntil', type: 'uint256' }
  ]
};
/** The deployed TrustRail contracts use OpenZeppelin's four-field EIP-712 domain. */
export function trustRailEip712Domain(chainId: number, verifyingContract: string) {
  if (chainId !== SEPOLIA_CHAIN_ID) throw new Error('EIP712_SEPOLIA_ONLY');
  return { name: 'TrustRail', version: '1', chainId, verifyingContract } as const;
}
export type SignerRole = keyof typeof ROLE_CONFIG;
export type SignerWallet = Wallet | HDNodeWallet;
export type AdmissionPermit = {
  orderId: string; quoteHash: string; wallet: string; counterparty: string; asset: string; netAmount: bigint | string | number;
  feeBps: bigint | string | number; policyVersion: bigint | string | number; epoch: bigint | string | number;
  nonce: bigint | string | number; validUntil: bigint | string | number;
};
export type SignerVerification = {
  mode: Environment['SIGNER_MODE']; chainId: number; admissionAddress: string; admissionRoleAddress: string; relayerAddress: string;
  admissionRoleGranted: boolean; disputeRoleGranted: boolean; rejectedPrivilegedAddresses: boolean; relayerBalanceWei: string; broadcast: 'DISABLED';
  storedAdmissionSigner: string; admissionSignerMatchesPermitWallet: boolean; admissionPolicyVersion: string;
};
export type PreparedRelayerTransaction = {
  to: string; data: string; value: string; nonce: number; gasLimit: string; maxFeePerGas: string; maxPriorityFeePerGas: string;
  functionName: string; requestHash: string; idempotencyKey: string;
};
export type PreparedAdmissionUpdate = { to: string; data: string; wallet: string; approved: boolean; gasLimit: string; signer: string; broadcast: 'DISABLED' };

function assertSepolia(env: Environment, execution = false) {
  if (env.CHAIN_ID !== SEPOLIA_CHAIN_ID) throw new Error('SIGNER_ADAPTER_SEPOLIA_ONLY');
  if (env.SIGNER_MODE === 'private_key' && !['development', 'test'].includes(env.APP_ENV)) throw new Error('PRIVATE_KEY_SIGNER_DEMO_ONLY');
  if (execution && (!env.CHAIN_BROADCAST_ENABLED || !env.CHAIN_TRADING_ENABLED)) throw new Error('CHAIN_BROADCAST_NOT_APPROVED');
}
function signerReferencePath(reference: string) { if (!reference || !reference.trim()) throw new Error('SIGNER_REFERENCE_REQUIRED'); return isAbsolute(reference) ? reference : resolve(process.cwd(), reference); }
function provider(env: Environment) { return new JsonRpcProvider(env.SEPOLIA_RPC_URL, SEPOLIA_CHAIN_ID, { staticNetwork: true }); }
function walletForPrivateKey(role: SignerRole, env: Environment) { const key = env[ROLE_CONFIG[role].privateKey]; if (!key) throw new Error(`${role}_PRIVATE_KEY_REQUIRED`); try { return new Wallet(key); } catch { throw new Error(`${role}_PRIVATE_KEY_INVALID`); } }
async function walletForKeystore(role: SignerRole, env: Environment) {
  const reference = signerReferencePath(env[ROLE_CONFIG[role].reference]); let contents: string;
  try { contents = await readFile(reference, 'utf8'); } catch { throw new Error(`${role}_SIGNER_KEYSTORE_UNREADABLE`); }
  const password = env[ROLE_CONFIG[role].password]; if (!password) throw new Error(`${role}_SIGNER_PASSWORD_REQUIRED`);
  try { return await Wallet.fromEncryptedJson(contents, password); } catch { throw new Error(`${role}_SIGNER_KEYSTORE_DECRYPT_FAILED`); }
}

const lower = (value: string) => value.toLowerCase();
function interfaceContract(address: string, signerOrProvider: any) { return new Contract(address, escrowAbi as any, signerOrProvider); }

export class EncryptedKeystoreSigner {
  private constructor(readonly role: SignerRole, readonly wallet: SignerWallet, readonly provider: JsonRpcProvider, readonly mode: Environment['SIGNER_MODE']) {}
  static async load(role: SignerRole, source: NodeJS.ProcessEnv = process.env) {
    const env = loadEnvironment(source); assertSepolia(env);
    const wallet = env.SIGNER_MODE === 'private_key' ? walletForPrivateKey(role, env) : await walletForKeystore(role, env);
    return new EncryptedKeystoreSigner(role, wallet.connect(provider(env)), provider(env), env.SIGNER_MODE);
  }
  async address() { return this.wallet.getAddress(); }
  async networkChainId() { return Number((await this.provider.getNetwork()).chainId); }
  async send(_request: TransactionRequest): Promise<never> { throw new Error('CHAIN_BROADCAST_DISABLED'); }
}

export async function verifyAdmissionSigner(source: NodeJS.ProcessEnv = process.env): Promise<SignerVerification> {
  const env = loadEnvironment(source); assertSepolia(env);
  const permitSigner = await EncryptedKeystoreSigner.load('ADMISSION', source); const relayer = await EncryptedKeystoreSigner.load('RELAYER', source);
  const roleSigner = await EncryptedKeystoreSigner.load('ADMISSION_ROLE', source);
  const admissionAddress = await permitSigner.address(); const admissionRoleAddress = await roleSigner.address(); const relayerAddress = await relayer.address();
  if ([admissionAddress, admissionRoleAddress, relayerAddress].some((value, index, all) => all.findIndex((item) => lower(item) === lower(value)) !== index)) throw new Error('SIGNER_WALLETS_MUST_BE_SEPARATE');
  const contract = interfaceContract(env.SEPOLIA_PROXY, permitSigner.provider); const admissionRole = await contract.ADMISSION_ROLE();
  const admissionRoleGranted = Boolean(await contract.hasRole(admissionRole, admissionRoleAddress));
  const admissionConfig = await readAdmissionChainConfig(permitSigner.provider, env.SEPOLIA_PROXY, admissionAddress);
  const feePolicy = await contract.feePolicy(); const forbidden = new Set([lower(env.SEPOLIA_MULTISIG), lower(env.SEPOLIA_TIMELOCK)]);
  if ([env.SEPOLIA_MULTISIG, env.SEPOLIA_TIMELOCK].some((value) => [admissionAddress, admissionRoleAddress, relayerAddress].some((address) => lower(value) === lower(address)))) throw new Error('SIGNER_IS_MULTISIG_OR_TIMELOCK');
  try {
    const safeOwners = await new Contract(env.SEPOLIA_MULTISIG, SAFE_ABI, permitSigner.provider).getOwners();
    for (const owner of safeOwners) {
      const ownerAddress = lower(String(owner));
      if ([admissionAddress, admissionRoleAddress, relayerAddress].some((address) => lower(address) === ownerAddress)) throw new Error('SIGNER_IS_SAFE_OWNER');
      forbidden.add(ownerAddress);
    }
  } catch (error) { if (error instanceof Error && error.message === 'SIGNER_IS_SAFE_OWNER') throw error; throw new Error('SAFE_OWNER_LOOKUP_FAILED'); }
  if (feePolicy[2] && [admissionAddress, admissionRoleAddress, relayerAddress].some((address) => lower(String(feePolicy[2])) === lower(address))) throw new Error('SIGNER_IS_TREASURY');
  if ([admissionAddress, admissionRoleAddress, relayerAddress].some((address) => forbidden.has(lower(address)))) throw new Error('SIGNER_IS_PRIVILEGED_OR_FORBIDDEN');
  let disputeRoleGranted = false;
  for (const roleName of GOVERNANCE_ROLE_NAMES) {
    const role = await contract[roleName]();
    const permitHasRole = await contract.hasRole(role, admissionAddress); const roleHasRole = await contract.hasRole(role, admissionRoleAddress); const relayerHasRole = await contract.hasRole(role, relayerAddress);
    if (roleName === 'DISPUTE_ROLE') { disputeRoleGranted = Boolean(relayerHasRole); if (permitHasRole || roleHasRole) throw new Error('SIGNER_HAS_PRIVILEGED_ROLE'); }
    else if (permitHasRole || roleHasRole || relayerHasRole) throw new Error('SIGNER_HAS_PRIVILEGED_ROLE');
  }
  const chainId = await permitSigner.networkChainId(); if (chainId !== SEPOLIA_CHAIN_ID) throw new Error('SIGNER_PROVIDER_CHAIN_MISMATCH');
  const relayerBalanceWei = (await relayer.provider.getBalance(relayerAddress)).toString();
  if (BigInt(relayerBalanceWei) <= 0n) throw new Error('RELAYER_SEPOLIA_ETH_BALANCE_REQUIRED');
  return { mode: env.SIGNER_MODE, chainId, admissionAddress, admissionRoleAddress, relayerAddress, admissionRoleGranted, disputeRoleGranted, rejectedPrivilegedAddresses: true, relayerBalanceWei, storedAdmissionSigner: admissionConfig.admissionSigner, admissionSignerMatchesPermitWallet: Boolean(admissionConfig.signerMatchesWallet), admissionPolicyVersion: admissionConfig.policyVersion.toString(), broadcast: 'DISABLED' };
}

function permitValid(permit: AdmissionPermit) {
  for (const field of ['orderId', 'quoteHash'] as const) if (!/^0x[0-9a-fA-F]{64}$/.test(permit[field])) throw new Error('ADMISSION_PERMIT_BYTES32_INVALID');
  for (const field of ['wallet', 'counterparty', 'asset'] as const) if (!/^0x[0-9a-fA-F]{40}$/.test(permit[field])) throw new Error('ADMISSION_PERMIT_ADDRESS_INVALID');
  if (BigInt(permit.validUntil) <= BigInt(Math.floor(Date.now() / 1000))) throw new Error('ADMISSION_PERMIT_EXPIRED');
}

export async function signAdmissionPermit(permit: AdmissionPermit, source: NodeJS.ProcessEnv = process.env) {
  permitValid(permit); const env = loadEnvironment(source); assertSepolia(env); const signer = await EncryptedKeystoreSigner.load('ADMISSION', source);
  const config = await readAdmissionChainConfig(signer.provider, env.SEPOLIA_PROXY, await signer.address());
  if (!config.signerMatchesWallet) throw new Error('ADMISSION_STORED_SIGNER_MISMATCH');
  const contract = interfaceContract(env.SEPOLIA_PROXY, signer.provider);
  const rawDomain = await contract.eip712Domain();
  const fields = Number(rawDomain[0]);
  // ERC-5267 bit 0x10 denotes salt. The deployed EscrowManager reports the
  // four-field domain (0x0f); never add a salt that the Solidity verifier omits.
  if ((fields & 0x0f) !== 0x0f || (fields & 0x10) !== 0) throw new Error('EIP712_DOMAIN_MISMATCH');
  const domain = trustRailEip712Domain(Number(rawDomain[3]), String(rawDomain[4]));
  if (String(rawDomain[1]) !== domain.name || String(rawDomain[2]) !== domain.version) throw new Error('EIP712_DOMAIN_MISMATCH');
  return signer.wallet.signTypedData(domain, EIP712_TYPES, permit);
}

/** Read-only/preflight orchestration for EscrowManager.setAdmission. The
 * caller must submit this calldata through the authorized Admission wallet;
 * this adapter intentionally has no broadcast path. */
export async function prepareAdmissionUpdate(wallet: string, approved: boolean, source: NodeJS.ProcessEnv = process.env): Promise<PreparedAdmissionUpdate> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet) || /^0x0{40}$/.test(wallet)) throw new Error('ADMISSION_WALLET_INVALID');
  const env = loadEnvironment(source); assertSepolia(env);
  const signer = await EncryptedKeystoreSigner.load('ADMISSION_ROLE', source); const signerAddress = await signer.address();
  const contract = interfaceContract(env.SEPOLIA_PROXY, signer.provider); const role = await contract.ADMISSION_ROLE();
  if (!await contract.hasRole(role, signerAddress)) throw new Error('ADMISSION_ROLE_NOT_GRANTED');
  const data = new Interface(escrowAbi as any).encodeFunctionData('setAdmission', [wallet, approved]);
  try { await signer.provider.call({ to: env.SEPOLIA_PROXY, data, from: signerAddress, value: 0n }); } catch { throw new Error('ADMISSION_UPDATE_SIMULATION_REVERTED'); }
  const gas = await signer.provider.estimateGas({ to: env.SEPOLIA_PROXY, data, from: signerAddress, value: 0n });
  if (gas > BigInt(env.RELAYER_MAX_GAS)) throw new Error('ADMISSION_UPDATE_GAS_LIMIT_EXCEEDED');
  return { to: env.SEPOLIA_PROXY, data, wallet: wallet.toLowerCase(), approved, gasLimit: gas.toString(), signer: signerAddress, broadcast: 'DISABLED' };
}

export async function prepareAdmissionRoleTransaction(wallet: string, approved: boolean, idempotencyKey: string, source: NodeJS.ProcessEnv = process.env): Promise<PreparedRelayerTransaction> {
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new Error('ADMISSION_IDEMPOTENCY_KEY_INVALID');
  const env = loadEnvironment(source); assertSepolia(env); const signer = await EncryptedKeystoreSigner.load('ADMISSION_ROLE', source); const address = await signer.address();
  const contract = interfaceContract(env.SEPOLIA_PROXY, signer.provider); const role = await contract.ADMISSION_ROLE(); if (!await contract.hasRole(role, address)) throw new Error('ADMISSION_ROLE_NOT_GRANTED');
  const data = new Interface(escrowAbi as any).encodeFunctionData('setAdmission', [wallet, approved]); const call = { to: env.SEPOLIA_PROXY, data, value: 0n, from: address };
  try { await signer.provider.call(call); } catch { throw new Error('ADMISSION_UPDATE_SIMULATION_REVERTED'); }
  const estimated = await signer.provider.estimateGas(call); const gasLimit = (estimated * 120n) / 100n; if (gasLimit > BigInt(env.RELAYER_MAX_GAS)) throw new Error('ADMISSION_UPDATE_GAS_LIMIT_EXCEEDED');
  const feeData = await signer.provider.getFeeData(); const maxFee = feeData.maxFeePerGas ?? feeData.gasPrice; const priority = feeData.maxPriorityFeePerGas ?? feeData.gasPrice; if (!maxFee || !priority) throw new Error('RELAYER_FEE_DATA_UNAVAILABLE');
  const maxAllowed = BigInt(Math.round(Number(env.RELAYER_MAX_FEE_GWEI) * 1e9)); if (maxFee > maxAllowed || priority > maxAllowed) throw new Error('RELAYER_MAX_FEE_EXCEEDED');
  return { to: env.SEPOLIA_PROXY, data, value: '0', nonce: await signer.provider.getTransactionCount(address, 'pending'), gasLimit: gasLimit.toString(), maxFeePerGas: maxFee.toString(), maxPriorityFeePerGas: priority.toString(), functionName: 'setAdmission', requestHash: keccak256(data), idempotencyKey };
}

export async function signAdmissionRoleTransaction(prepared: PreparedRelayerTransaction, approval: string, source: NodeJS.ProcessEnv = process.env) {
  const env = loadEnvironment(source); assertSepolia(env, true); if (!env.CHAIN_BROADCAST_APPROVAL || approval !== env.CHAIN_BROADCAST_APPROVAL) throw new Error('CHAIN_BROADCAST_APPROVAL_REQUIRED');
  const signer = await EncryptedKeystoreSigner.load('ADMISSION_ROLE', source); const address = await signer.address(); if (prepared.to.toLowerCase() !== env.SEPOLIA_PROXY.toLowerCase() || prepared.functionName !== 'setAdmission') throw new Error('ADMISSION_TRANSACTION_NOT_ALLOWED');
  const role = await interfaceContract(env.SEPOLIA_PROXY, signer.provider).ADMISSION_ROLE(); if (!await interfaceContract(env.SEPOLIA_PROXY, signer.provider).hasRole(role, address)) throw new Error('ADMISSION_ROLE_NOT_GRANTED');
  try { await signer.provider.call({ to: prepared.to, data: prepared.data, value: 0n, from: address }); } catch { throw new Error('ADMISSION_UPDATE_SIMULATION_REVERTED'); }
  const currentNonce = await signer.provider.getTransactionCount(address, 'pending'); if (currentNonce !== prepared.nonce) throw new Error('ADMISSION_NONCE_CHANGED');
  const maxAllowed = BigInt(Math.round(Number(env.RELAYER_MAX_FEE_GWEI) * 1e9)); if (BigInt(prepared.maxFeePerGas) > maxAllowed || BigInt(prepared.maxPriorityFeePerGas) > maxAllowed) throw new Error('RELAYER_MAX_FEE_EXCEEDED');
  const rawTransaction = await signer.wallet.signTransaction({ to: prepared.to, data: prepared.data, value: 0n, nonce: prepared.nonce, gasLimit: BigInt(prepared.gasLimit), maxFeePerGas: BigInt(prepared.maxFeePerGas), maxPriorityFeePerGas: BigInt(prepared.maxPriorityFeePerGas), chainId: SEPOLIA_CHAIN_ID }); return { rawTransaction, hash: keccak256(rawTransaction) };
}

export async function broadcastSignedAdmissionRoleTransaction(rawTransaction: string, approval: string, source: NodeJS.ProcessEnv = process.env) {
  const env = loadEnvironment(source); assertSepolia(env, true); if (!env.CHAIN_BROADCAST_APPROVAL || approval !== env.CHAIN_BROADCAST_APPROVAL) throw new Error('CHAIN_BROADCAST_APPROVAL_REQUIRED');
  const signer = await EncryptedKeystoreSigner.load('ADMISSION_ROLE', source); const signedTx = Transaction.from(rawTransaction); const parsed = new Interface(escrowAbi as any).parseTransaction({ data: signedTx.data, value: signedTx.value });
  if (signedTx.chainId !== BigInt(SEPOLIA_CHAIN_ID) || signedTx.to?.toLowerCase() !== env.SEPOLIA_PROXY.toLowerCase() || signedTx.value !== 0n || !parsed || parsed.name !== 'setAdmission' || signedTx.from?.toLowerCase() !== (await signer.address()).toLowerCase()) throw new Error('ADMISSION_SIGNED_TRANSACTION_NOT_ALLOWED');
  if (signedTx.gasLimit > BigInt(env.RELAYER_MAX_GAS)) throw new Error('RELAYER_GAS_LIMIT_EXCEEDED'); const tx = await signer.provider.broadcastTransaction(rawTransaction); return { hash: tx.hash, receipt: await tx.wait(env.CHAIN_CONFIRMATIONS) };
}

const preparedByKey = new Map<string, PreparedRelayerTransaction>();
export async function prepareAuthorizedRelayerTransaction(functionName: string, args: readonly unknown[], idempotencyKey: string, source: NodeJS.ProcessEnv = process.env): Promise<PreparedRelayerTransaction> {
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) throw new Error('RELAYER_IDEMPOTENCY_KEY_INVALID');
  if (!RELAYER_FUNCTIONS.has(functionName)) throw new Error('RELAYER_FUNCTION_NOT_ALLOWED');
  const env = loadEnvironment(source); assertSepolia(env); const signer = await EncryptedKeystoreSigner.load('RELAYER', source);
  const iface = new Interface(escrowAbi as any); let data: string;
  try { data = iface.encodeFunctionData(functionName, [...args]); } catch { throw new Error('RELAYER_ARGUMENTS_INVALID'); }
  const requestHash = (await import('node:crypto')).createHash('sha256').update(`${env.SEPOLIA_PROXY}:${functionName}:${data}`).digest('hex');
  if (functionName === 'resolveDispute') {
    const contract = interfaceContract(env.SEPOLIA_PROXY, signer.provider);
    const role = await contract.DISPUTE_ROLE();
    if (!await contract.hasRole(role, await signer.address())) throw new Error('RELAYER_DISPUTE_ROLE_NOT_GRANTED');
  }
  const previous = preparedByKey.get(idempotencyKey); if (previous) { if (previous.requestHash !== requestHash) throw new Error('RELAYER_IDEMPOTENCY_BODY_MISMATCH'); return previous; }
  const to = env.SEPOLIA_PROXY; const from = await signer.address(); const call = { to, data, value: 0n, from };
  try { await signer.provider.call(call); } catch { throw new Error('RELAYER_SIMULATION_REVERTED'); }
  let estimated: bigint; try { estimated = await signer.provider.estimateGas({ ...call, from: await signer.address() }); } catch { throw new Error('RELAYER_GAS_ESTIMATION_FAILED'); }
  const gasLimit = (estimated * 120n) / 100n; const maxGas = BigInt(env.RELAYER_MAX_GAS); if (gasLimit > maxGas) throw new Error('RELAYER_GAS_LIMIT_EXCEEDED');
  const feeData = await signer.provider.getFeeData(); const maxFee = feeData.maxFeePerGas ?? feeData.gasPrice; const priority = feeData.maxPriorityFeePerGas ?? feeData.gasPrice; if (!maxFee || !priority) throw new Error('RELAYER_FEE_DATA_UNAVAILABLE');
  const maxFeeAllowed = BigInt(Math.round(Number(env.RELAYER_MAX_FEE_GWEI) * 1e9)); if (maxFee > maxFeeAllowed) throw new Error('RELAYER_MAX_FEE_EXCEEDED');
  const prepared = { to, data, value: '0', nonce: await signer.provider.getTransactionCount(await signer.address(), 'pending'), gasLimit: gasLimit.toString(), maxFeePerGas: maxFee.toString(), maxPriorityFeePerGas: priority.toString(), functionName, requestHash, idempotencyKey };
  preparedByKey.set(idempotencyKey, prepared); return prepared;
}

export async function verifyRelayerReceipt(txHash: string, source: NodeJS.ProcessEnv = process.env) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new Error('RELAYER_TX_HASH_INVALID'); const env = loadEnvironment(source); assertSepolia(env); const rpc = provider(env); const receipt = await rpc.getTransactionReceipt(txHash);
  if (!receipt) throw new Error('RELAYER_RECEIPT_NOT_FOUND'); if (lower(receipt.to ?? '') !== lower(env.SEPOLIA_PROXY)) throw new Error('RELAYER_RECEIPT_DESTINATION_INVALID'); if (receipt.status !== 1) throw new Error('RELAYER_RECEIPT_FAILED');
  const head = await rpc.getBlockNumber(); const confirmations = head - receipt.blockNumber + 1; if (confirmations < env.CHAIN_CONFIRMATIONS) throw new Error('RELAYER_RECEIPT_NOT_FINAL');
  return { status: 'PASS', blockNumber: receipt.blockNumber.toString(), confirmations: confirmations.toString(), to: env.SEPOLIA_PROXY };
}

/**
 * Explicit execution boundary. This function is never called by API request
 * handlers. It requires both chain flags and a one-shot approval value supplied
 * out-of-band by the operator. All simulation, destination, nonce and fee
 * checks are repeated immediately before submission.
 */
export async function executeAuthorizedRelayerTransaction(prepared: PreparedRelayerTransaction, approval: string, source: NodeJS.ProcessEnv = process.env) {
  const env = loadEnvironment(source); assertSepolia(env, true);
  if (!env.CHAIN_BROADCAST_APPROVAL || approval !== env.CHAIN_BROADCAST_APPROVAL) throw new Error('CHAIN_BROADCAST_APPROVAL_REQUIRED');
  const signer = await EncryptedKeystoreSigner.load('RELAYER', source);
  if (prepared.to.toLowerCase() !== env.SEPOLIA_PROXY.toLowerCase()) throw new Error('RELAYER_DESTINATION_INVALID');
  if (!RELAYER_FUNCTIONS.has(prepared.functionName)) throw new Error('RELAYER_FUNCTION_NOT_ALLOWED');
  const address = await signer.address();
  try { await signer.provider.call({ to: prepared.to, data: prepared.data, value: BigInt(prepared.value), from: address }); } catch { throw new Error('RELAYER_SIMULATION_REVERTED'); }
  let estimated: bigint;
  try { estimated = await signer.provider.estimateGas({ to: prepared.to, data: prepared.data, value: BigInt(prepared.value), from: address }); } catch { throw new Error('RELAYER_GAS_ESTIMATION_FAILED'); }
  if (estimated > BigInt(prepared.gasLimit)) throw new Error('RELAYER_GAS_LIMIT_EXCEEDED');
  const currentNonce = await signer.provider.getTransactionCount(address, 'pending');
  if (currentNonce !== prepared.nonce) throw new Error('RELAYER_NONCE_CHANGED');
  const maxFee = BigInt(prepared.maxFeePerGas); const priority = BigInt(prepared.maxPriorityFeePerGas);
  const maxAllowed = BigInt(Math.round(Number(env.RELAYER_MAX_FEE_GWEI) * 1e9));
  if (maxFee > maxAllowed || priority > maxAllowed) throw new Error('RELAYER_MAX_FEE_EXCEEDED');
  const tx = await signer.wallet.sendTransaction({ to: prepared.to, data: prepared.data, value: BigInt(prepared.value), nonce: prepared.nonce, gasLimit: BigInt(prepared.gasLimit), maxFeePerGas: maxFee, maxPriorityFeePerGas: priority, chainId: SEPOLIA_CHAIN_ID });
  return { hash: tx.hash, receipt: await tx.wait(env.CHAIN_CONFIRMATIONS) };
}

/** Signs the exact prepared transaction without submitting it. The caller must
 * persist the returned hash before crossing the explicit broadcast boundary. */
export async function signAuthorizedRelayerTransaction(prepared: PreparedRelayerTransaction, approval: string, source: NodeJS.ProcessEnv = process.env) {
  const env = loadEnvironment(source); assertSepolia(env, true);
  if (!env.CHAIN_BROADCAST_APPROVAL || approval !== env.CHAIN_BROADCAST_APPROVAL) throw new Error('CHAIN_BROADCAST_APPROVAL_REQUIRED');
  const signer = await EncryptedKeystoreSigner.load('RELAYER', source);
  if (prepared.to.toLowerCase() !== env.SEPOLIA_PROXY.toLowerCase() || !RELAYER_FUNCTIONS.has(prepared.functionName)) throw new Error('RELAYER_TRANSACTION_NOT_ALLOWED');
  const address = await signer.address();
  try { await signer.provider.call({ to: prepared.to, data: prepared.data, value: BigInt(prepared.value), from: address }); } catch { throw new Error('RELAYER_SIMULATION_REVERTED'); }
  let estimated: bigint;
  try { estimated = await signer.provider.estimateGas({ to: prepared.to, data: prepared.data, value: BigInt(prepared.value), from: address }); } catch { throw new Error('RELAYER_GAS_ESTIMATION_FAILED'); }
  if (estimated > BigInt(prepared.gasLimit) || BigInt(prepared.gasLimit) > BigInt(env.RELAYER_MAX_GAS)) throw new Error('RELAYER_GAS_LIMIT_EXCEEDED');
  const maxAllowed = BigInt(Math.round(Number(env.RELAYER_MAX_FEE_GWEI) * 1e9));
  if (BigInt(prepared.maxFeePerGas) > maxAllowed || BigInt(prepared.maxPriorityFeePerGas) > maxAllowed) throw new Error('RELAYER_MAX_FEE_EXCEEDED');
  const currentNonce = await signer.provider.getTransactionCount(address, 'pending');
  if (currentNonce !== prepared.nonce) throw new Error('RELAYER_NONCE_CHANGED');
  const rawTransaction = await signer.wallet.signTransaction({ to: prepared.to, data: prepared.data, value: BigInt(prepared.value), nonce: prepared.nonce, gasLimit: BigInt(prepared.gasLimit), maxFeePerGas: BigInt(prepared.maxFeePerGas), maxPriorityFeePerGas: BigInt(prepared.maxPriorityFeePerGas), chainId: SEPOLIA_CHAIN_ID });
  return { rawTransaction, hash: keccak256(rawTransaction) };
}

export async function broadcastSignedRelayerTransaction(rawTransaction: string, approval: string, source: NodeJS.ProcessEnv = process.env) {
  const env = loadEnvironment(source); assertSepolia(env, true);
  if (!env.CHAIN_BROADCAST_APPROVAL || approval !== env.CHAIN_BROADCAST_APPROVAL) throw new Error('CHAIN_BROADCAST_APPROVAL_REQUIRED');
  const signer = await EncryptedKeystoreSigner.load('RELAYER', source);
  const signedTx = Transaction.from(rawTransaction);
  const parsed = new Interface(escrowAbi as any).parseTransaction({ data: signedTx.data, value: signedTx.value });
  if (signedTx.chainId !== BigInt(SEPOLIA_CHAIN_ID) || signedTx.to?.toLowerCase() !== env.SEPOLIA_PROXY.toLowerCase() || signedTx.value !== 0n || !parsed || !RELAYER_FUNCTIONS.has(parsed.name)) throw new Error('RELAYER_SIGNED_TRANSACTION_NOT_ALLOWED');
  if (signedTx.gasLimit > BigInt(env.RELAYER_MAX_GAS)) throw new Error('RELAYER_GAS_LIMIT_EXCEEDED');
  const maxAllowed = BigInt(Math.round(Number(env.RELAYER_MAX_FEE_GWEI) * 1e9));
  if ((signedTx.maxFeePerGas ?? signedTx.gasPrice ?? 0n) > maxAllowed || (signedTx.maxPriorityFeePerGas ?? 0n) > maxAllowed) throw new Error('RELAYER_MAX_FEE_EXCEEDED');
  if (signedTx.from?.toLowerCase() !== (await signer.address()).toLowerCase()) throw new Error('RELAYER_SIGNER_MISMATCH');
  const tx = await signer.provider.broadcastTransaction(rawTransaction);
  return { hash: tx.hash, receipt: await tx.wait(env.CHAIN_CONFIRMATIONS) };
}

/** Read-only recovery probe for an intent that already has a persisted hash.
 * It deliberately does not rebroadcast or alter chain state. */
export async function inspectRelayerTransaction(txHash: string, source: NodeJS.ProcessEnv = process.env) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) throw new Error('RELAYER_TX_HASH_INVALID');
  const env = loadEnvironment(source); assertSepolia(env);
  const rpc = provider(env);
  const receipt = await rpc.getTransactionReceipt(txHash);
  if (receipt) {
    if (lower(receipt.to ?? '') !== lower(env.SEPOLIA_PROXY)) return { status: 'FAILED' as const, hash: txHash, receipt };
    if (receipt.status !== 1) return { status: 'FAILED' as const, hash: txHash, receipt };
    const block = await rpc.getBlock(receipt.blockNumber);
    if (!block || lower(block.hash ?? '') !== lower(receipt.blockHash)) return { status: 'UNKNOWN' as const, hash: txHash, receipt: null };
    const confirmations = await rpc.getBlockNumber() - receipt.blockNumber + 1;
    if (confirmations < env.CHAIN_CONFIRMATIONS) return { status: 'PENDING' as const, hash: txHash, receipt };
    return { status: 'CONFIRMED' as const, hash: txHash, receipt };
  }
  const pending = await rpc.getTransaction(txHash);
  return pending ? { status: 'PENDING' as const, hash: txHash, receipt: null } : { status: 'UNKNOWN' as const, hash: txHash, receipt: null };
}
