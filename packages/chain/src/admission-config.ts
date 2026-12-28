import { AbiCoder, Contract, JsonRpcProvider, keccak256 } from 'ethers';

export const TRUSTRAIL_STORAGE_LOCATION = '0xe000942788bf076ed4facefd8f02469dbe0a196b74cbac9205870126eff2a800';
const ESCROW_READ_ABI = [
  'function ADMISSION_ROLE() view returns (bytes32)',
  'function hasRole(bytes32,address) view returns (bool)',
  'function eip712Domain() view returns (bytes1,string,string,uint256,address,bytes32,uint256[])'
];

function slot(offset: bigint) { return BigInt(TRUSTRAIL_STORAGE_LOCATION) + offset; }
function wordToAddress(word: string) { return `0x${word.slice(-40)}`; }
function mappingSlot(wallet: string, base: bigint) {
  return keccak256(new AbiCoder().encode(['address', 'uint256'], [wallet, base]));
}

export type AdmissionChainConfig = {
  admissionSigner: string;
  policyVersion: bigint;
  wallet?: string;
  approved?: boolean;
  epoch?: bigint;
  signerMatchesWallet?: boolean;
};

/** Reads the EscrowManager ERC-7201 layout without adding an unsafe ABI getter. */
export async function readAdmissionChainConfig(provider: JsonRpcProvider, proxy: string, wallet?: string): Promise<AdmissionChainConfig> {
  const policyVersion = BigInt(await provider.getStorage(proxy, slot(16n)));
  const admissionSigner = wordToAddress(await provider.getStorage(proxy, slot(17n)));
  if (!wallet) return { admissionSigner, policyVersion };
  const base = BigInt(mappingSlot(wallet, 4n));
  const admissionWord = await provider.getStorage(proxy, base);
  const epochWord = await provider.getStorage(proxy, base + 1n);
  return { admissionSigner, policyVersion, wallet: wallet.toLowerCase(), approved: BigInt(admissionWord) !== 0n, epoch: BigInt(epochWord), signerMatchesWallet: admissionSigner.toLowerCase() === wallet.toLowerCase() };
}

export async function verifyAdmissionConfiguration(provider: JsonRpcProvider, proxy: string, admissionWallet: string) {
  const contract = new Contract(proxy, ESCROW_READ_ABI, provider);
  const role = await contract.ADMISSION_ROLE();
  const roleGranted = Boolean(await contract.hasRole(role, admissionWallet));
  const config = await readAdmissionChainConfig(provider, proxy, admissionWallet);
  return { ...config, roleGranted, signerMatchesWallet: config.admissionSigner.toLowerCase() === admissionWallet.toLowerCase() };
}
