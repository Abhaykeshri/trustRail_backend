import { describe, expect, it } from 'vitest';
import { decryptSyntheticKycDocument, encryptSyntheticKycDocument } from '../packages/infrastructure/src/secure-kyc';

describe('development synthetic KYC encryption', () => {
  const key = '11'.repeat(32);
  it('round trips plaintext and produces authenticated ciphertext', () => { const plain = Buffer.from('synthetic identity document'); const encrypted = encryptSyntheticKycDocument(plain, key); expect(encrypted).not.toContain(plain.toString()); expect(Buffer.from(decryptSyntheticKycDocument(encrypted, key)).toString()).toBe(plain.toString()); });
  it('rejects tampering and wrong keys', () => { const encrypted = encryptSyntheticKycDocument(Buffer.from('document'), key); const parts = encrypted.split('.'); parts[3] = `${parts[3]}A`; expect(() => decryptSyntheticKycDocument(parts.join('.'), key)).toThrow(); expect(() => decryptSyntheticKycDocument(encrypted, '22'.repeat(32))).toThrow(); });
  it('requires a 256-bit key', () => { expect(() => encryptSyntheticKycDocument(Buffer.from('x'), 'short')).toThrow('KYC_DEV_ENCRYPTION_KEY_MUST_BE_256_BITS'); });
});
