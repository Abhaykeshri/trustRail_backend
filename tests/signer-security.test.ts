import { describe, expect, it } from 'vitest';
import { Wallet } from 'ethers';
import { EncryptedKeystoreSigner, prepareAuthorizedRelayerTransaction, signAdmissionPermit } from '../packages/chain/src/keystore-signer';

describe('Sepolia signer security', () => {
  const baseEnvironment = {
    ...process.env,
    CHAIN_PROFILE: 'sepolia-demo',
    SEPOLIA_PROXY: '0x' + 'aa'.repeat(20),
    SEPOLIA_IMPLEMENTATION: '0x' + 'bb'.repeat(20),
    SEPOLIA_MULTISIG: '0x' + 'cc'.repeat(20),
    SEPOLIA_TIMELOCK: '0x' + 'dd'.repeat(20),
    SEPOLIA_USDT: '0x' + 'ee'.repeat(20),
    SEPOLIA_USDC: '0x' + 'ff'.repeat(20),
    SEPOLIA_RPC_URL: 'http://127.0.0.1:8545',
    ESCROW_ABI_PATH: 'contracts/abi/EscrowManager.json',
    ESCROW_ABI_SHA256: '0'.repeat(64),
    KAFKA_CLIENT_ID: 'signer-test',
    KAFKA_GROUP_PREFIX: 'signer-test',
    KAFKA_TOPIC_PREFIX: 'signer-test',
  };

  it('derives separate demo private-key signers without exposing key material', async () => {
    const admission = Wallet.createRandom();
    const relayer = Wallet.createRandom();
    const source = { ...baseEnvironment, SIGNER_MODE: 'private_key', APP_ENV: 'development', CHAIN_ID: '11155111', CHAIN_TRADING_ENABLED: 'false', CHAIN_BROADCAST_ENABLED: 'false', ADMISSION_PRIVATE_KEY: admission.privateKey, RELAYER_PRIVATE_KEY: relayer.privateKey };
    const loadedAdmission = await EncryptedKeystoreSigner.load('ADMISSION', source);
    const loadedRelayer = await EncryptedKeystoreSigner.load('RELAYER', source);
    expect(await loadedAdmission.address()).toBe(admission.address);
    expect(await loadedRelayer.address()).toBe(relayer.address);
    expect(admission.address).not.toBe(relayer.address);
  });

  it('rejects private-key mode outside the demo environment', async () => {
    const source = { ...baseEnvironment, SIGNER_MODE: 'private_key', APP_ENV: 'production', CHAIN_ID: '11155111', CHAIN_TRADING_ENABLED: 'false', CHAIN_BROADCAST_ENABLED: 'false', ADMISSION_PRIVATE_KEY: '0x' + '11'.repeat(32), RELAYER_PRIVATE_KEY: '0x' + '22'.repeat(32) };
    await expect(EncryptedKeystoreSigner.load('ADMISSION', source)).rejects.toThrow('PRIVATE_KEY_SIGNER_DEMO_ONLY');
  });

  it('rejects non-Sepolia signing and relayer functions outside the allowlist', async () => {
    const source = { ...baseEnvironment, SIGNER_MODE: 'private_key', APP_ENV: 'development', CHAIN_ID: '1', CHAIN_TRADING_ENABLED: 'false', CHAIN_BROADCAST_ENABLED: 'false', ADMISSION_PRIVATE_KEY: '0x' + '11'.repeat(32), RELAYER_PRIVATE_KEY: '0x' + '22'.repeat(32) };
    await expect(EncryptedKeystoreSigner.load('ADMISSION', source)).rejects.toThrow('SIGNER_ADAPTER_SEPOLIA_ONLY');
    await expect(prepareAuthorizedRelayerTransaction('setTreasury', [], 'security-test-key', process.env)).rejects.toThrow('RELAYER_FUNCTION_NOT_ALLOWED');
  });

  it('rejects expired admission permits before any provider/signature work', async () => {
    const zero = '0x' + '00'.repeat(32);
    await expect(signAdmissionPermit({ orderId: zero, quoteHash: zero, wallet: '0x' + '11'.repeat(20), counterparty: '0x' + '22'.repeat(20), asset: '0x' + '33'.repeat(20), netAmount: 1, feeBps: 20, policyVersion: 1, epoch: 1, nonce: 1, validUntil: 1 }, process.env)).rejects.toThrow('ADMISSION_PERMIT_EXPIRED');
  });
});
