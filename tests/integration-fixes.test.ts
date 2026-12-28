import { describe, expect, it, vi } from 'vitest';
import { Interface } from 'ethers';
import { normalizedTxHashes, trustRailEip712Domain, prepareAdmissionSignerGovernance } from '../packages/chain/src';
import { admissionIntentDedupeKey, canonicalDisputeCaseStatus, feeExecutionMatches, publicTransactionIntent, replayCanonicalOrderState } from '../packages/db/src/repositories';
import { encodeIntentCalldata, isUnknownTransactionOutcome } from '../packages/chain/src/transaction-intent-worker';
import { HttpEnvelopeEncryptionProvider, HttpMalwareScanner, createProductionKycProviders } from '../packages/infrastructure/src/secure-kyc';
import { ADMIN_BOOTSTRAP_CONFIRMATION, parseAdminBootstrapArgs } from '../packages/operations/src/admin-bootstrap';

describe('integration defect regressions', () => {
  it('uses the four-field deployed EIP-712 domain and rejects mainnet domains', () => {
    expect(trustRailEip712Domain(11155111, `0x${'11'.repeat(20)}`)).toEqual({ name: 'TrustRail', version: '1', chainId: 11155111, verifyingContract: `0x${'11'.repeat(20)}` });
    expect(() => trustRailEip712Domain(1, `0x${'11'.repeat(20)}`)).toThrow('EIP712_SEPOLIA_ONLY');
  });

  it('normalizes PostgreSQL tx_hashes and camelCase txHashes without losing recovery history', () => {
    expect(normalizedTxHashes({ tx_hashes: ['0xabc', 4] })).toEqual(['0xabc']);
    expect(normalizedTxHashes({ txHashes: ['0xdef'] })).toEqual(['0xdef']);
    expect(normalizedTxHashes({ tx_hashes: null })).toEqual([]);
  });

  it('returns only the public transaction-intent DTO and never signer or signed payload fields', () => {
    const dto = publicTransactionIntent({ id: 'intent-1', action: 'SET_ADMISSION', status: 'SUBMITTED', tx_hashes: ['0xabc'], signer_ref: 'ADMISSION_ROLE', signed_transaction: '0xdeadbeef', payload: { walletAddress: '0xsecret' }, lease_until: new Date(), fence: 4 });
    expect(dto).toMatchObject({ id: 'intent-1', action: 'SET_ADMISSION', status: 'SUBMITTED', txHashes: ['0xabc'] });
    expect(dto).not.toHaveProperty('signerRef');
    expect(dto).not.toHaveProperty('signer_ref');
    expect(dto).not.toHaveProperty('signedTransaction');
    expect(dto).not.toHaveProperty('signed_transaction');
    expect(dto).not.toHaveProperty('payload');
  });

  it('requires an exact Privy user ID and explicit admin bootstrap confirmation', () => {
    expect(parseAdminBootstrapArgs(['--privy-user-id', 'did:privy:abc123', '--confirm', ADMIN_BOOTSTRAP_CONFIRMATION])).toEqual({ privyUserId: 'did:privy:abc123', confirmation: ADMIN_BOOTSTRAP_CONFIRMATION });
    expect(() => parseAdminBootstrapArgs(['--privy-user-id', 'did:privy:abc123'])).toThrow('EXPLICIT_BOOTSTRAP_CONFIRMATION_REQUIRED');
    expect(() => parseAdminBootstrapArgs(['--privy-user-id', 'not-a-privy-id', '--confirm', ADMIN_BOOTSTRAP_CONFIRMATION])).toThrow('PRIVY_USER_ID_REQUIRED');
  });

  it('replays surviving canonical order events after a reorg, including both dispute outcomes', () => {
    const common = [
      { eventName: 'OrderLocked' },
      { eventName: 'PaymentMarked' },
      { eventName: 'DisputeOpened' }
    ];
    expect(replayCanonicalOrderState([...common, { eventName: 'DisputeResolved', payload: { releasedToBuyer: true } }])).toEqual({ state: 'RELEASED', dispute: false });
    expect(replayCanonicalOrderState([...common, { eventName: 'DisputeResolved', payload: { releasedToBuyer: false } }])).toEqual({ state: 'REFUNDED', dispute: false });
    expect(replayCanonicalOrderState([...common, { eventName: 'OrderCancelled' }])).toEqual({ state: 'CANCELLED', dispute: false });
  });

  it('encodes KYC admission intents and validates fee execution calldata', () => {
    const admission = encodeIntentCalldata('SET_ADMISSION', { functionName: 'setAdmission', args: [`0x${'33'.repeat(20)}`, true] });
    expect(admission.functionName).toBe('setAdmission');
    expect(admission.data).toMatch(/^0x/);
    const execution = { operationId: `0x${'44'.repeat(32)}`, target: `0x${'11'.repeat(20)}`, data: new Interface(['function setFeeBps(uint256)']).encodeFunctionData('setFeeBps', [20]) };
    expect(feeExecutionMatches(execution, { newFeeBps: '20' }, `0x${'11'.repeat(20)}`, 20)).toBe(true);
    expect(feeExecutionMatches(execution, { newFeeBps: '21' }, `0x${'11'.repeat(20)}`, 20)).toBe(false);
  });

  it('uses approval-event identity in admission dedupe keys and never rolls back an unknown outcome', () => {
    const wallet = `0x${'33'.repeat(20)}`;
    expect(admissionIntentDedupeKey(wallet, true, 'kyc:case:1')).toBe(admissionIntentDedupeKey(wallet.toUpperCase(), true, 'kyc:case:1'));
    expect(admissionIntentDedupeKey(wallet, true, 'kyc:case:1')).not.toBe(admissionIntentDedupeKey(wallet, false, 'kyc:case:1'));
    expect(isUnknownTransactionOutcome(new Error('TX_INTENT_OUTCOME_UNKNOWN_NO_RESIGN'))).toBe(true);
    expect(isUnknownTransactionOutcome(new Error('RELAYER_SIMULATION_REVERTED'))).toBe(false);
    expect(canonicalDisputeCaseStatus([], true)).toBe('OPEN');
    expect(canonicalDisputeCaseStatus([{ eventName: 'DisputeOpened' }, { eventName: 'DisputeResolved' }], false)).toBe('RESOLVED');
  });

  it('prepares the separate stored admissionSigner governance operation', () => {
    const prepared = prepareAdmissionSignerGovernance(`0x${'22'.repeat(20)}`, { CHAIN_ID: 11155111, SEPOLIA_PROXY: `0x${'11'.repeat(20)}`, SEPOLIA_TIMELOCK: `0x${'33'.repeat(20)}`, EXPECTED_TIMELOCK_DELAY_SECONDS: 172800 }, 'rotation-1');
    expect(prepared.data).toMatch(/^0x/);
    expect(prepared.scheduleBatchData).toMatch(/^0x/);
    expect(prepared.operationId).toMatch(/^0x[0-9a-f]{64}$/);
    expect(prepared.broadcast).toBe('DISABLED');
    expect(() => prepareAdmissionSignerGovernance(`0x${'00'.repeat(20)}`, { CHAIN_ID: 11155111, SEPOLIA_PROXY: `0x${'11'.repeat(20)}`, SEPOLIA_TIMELOCK: `0x${'33'.repeat(20)}`, EXPECTED_TIMELOCK_DELAY_SECONDS: 172800 })).toThrow('ADMISSION_SIGNER_ADDRESS_INVALID');
  });

  it('fails closed when production KMS or malware provider configuration is incomplete', () => {
    expect(() => createProductionKycProviders({ APP_ENV: 'production', KMS_PROVIDER: '', KMS_ENDPOINT: '', KMS_AUTH_TOKEN: '', KMS_KEY_REF: '', MALWARE_SCANNER_PROVIDER: '', MALWARE_SCANNER_ENDPOINT: '', MALWARE_SCANNER_AUTH_TOKEN: '' })).toThrow('KMS_PROVIDER_NOT_CONFIGURED');
  });

  it('uses authenticated production HTTP KMS and malware adapters with provider responses', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ciphertextBase64: Buffer.from('cipher').toString('base64'), keyRef: 'kms/demo' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ plaintextBase64: Buffer.from('plain').toString('base64') }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ clean: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const kms = new HttpEnvelopeEncryptionProvider('https://kms.example', 'server-token', 'kms/demo');
    const encrypted = await kms.encrypt(new Uint8Array(Buffer.from('plain')));
    expect(Buffer.from(encrypted.ciphertext).toString()).toBe('cipher');
    expect(Buffer.from(await kms.decrypt(encrypted.ciphertext, encrypted.keyRef)).toString()).toBe('plain');
    expect(await new HttpMalwareScanner('https://scanner.example/scan', 'scanner-token').scan(new Uint8Array(Buffer.from('plain')))).toEqual({ clean: true, scanner: 'production-http' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });
});
