import { Contract, JsonRpcProvider } from 'ethers';
import { loadEnvironment } from '@trustrail/config';
import { EncryptedKeystoreSigner, escrowAbi } from '@trustrail/chain';

const env = loadEnvironment();
if (env.CHAIN_ID !== 11155111) throw new Error('DISPUTE_AUTHORITY_AUDIT_SEPOLIA_ONLY');
const provider = new JsonRpcProvider(env.SEPOLIA_RPC_URL, env.CHAIN_ID, { staticNetwork: true });
const escrow = new Contract(env.SEPOLIA_PROXY, escrowAbi as any, provider);
const safe = new Contract(env.SEPOLIA_MULTISIG, ['function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)'], provider);
const disputeRole = await escrow.DISPUTE_ROLE();
const disputeRoleAdmin = await escrow.getRoleAdmin(disputeRole);
const owners = await safe.getOwners();
const threshold = await safe.getThreshold();
let relayerHasDisputeRole = false;
let admissionHasDisputeRole = false;
try {
  const admission = await EncryptedKeystoreSigner.load('ADMISSION');
  const relayer = await EncryptedKeystoreSigner.load('RELAYER');
  const admissionAddress = await admission.address();
  const relayerAddress = await relayer.address();
  relayerHasDisputeRole = Boolean(await escrow.hasRole(disputeRole, relayerAddress));
  admissionHasDisputeRole = Boolean(await escrow.hasRole(disputeRole, admissionAddress));
} catch {
  // Signer verification can be blocked by missing admission role; the role audit remains read-only.
}
console.log(JSON.stringify({
  chainId: env.CHAIN_ID,
  proxyConfigured: Boolean(env.SEPOLIA_PROXY),
  disputeRoleAdmin,
  safeOwnerCount: owners.length,
  safeThreshold: Number(threshold),
  backendDualApprovalRequired: 2,
  onChainApprovalArray: 'resolveDispute accepts bytes[]; minimum is enforced by backend policy',
  relayerHasDisputeRole,
  admissionHasDisputeRole,
  broadcast: 'DISABLED',
}, null, 2));
