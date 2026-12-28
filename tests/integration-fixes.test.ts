import { describe, expect, it, vi } from 'vitest';
import { normalizedTxHashes, trustRailEip712Domain } from '../packages/chain/src';
import { HttpEnvelopeEncryptionProvider, HttpMalwareScanner, createProductionKycProviders } from '../packages/infrastructure/src/secure-kyc';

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
