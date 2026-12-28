import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Environment } from '@trustrail/config';

const prefix = 'v1';
const EICAR_MARKER = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
export function scanSyntheticKycDocument(plain: Uint8Array) { const text = Buffer.from(plain).toString('ascii'); if (text.includes(EICAR_MARKER)) throw new Error('MALWARE_SCAN_REJECTED'); return { clean: true, scanner: 'development-signature-guard' as const }; }

export interface MalwareScanner { scan(document: Uint8Array): Promise<{ clean: true; scanner: string }> }
export interface EnvelopeEncryptionProvider { encrypt(document: Uint8Array): Promise<{ ciphertext: Uint8Array; keyRef: string }>; decrypt(ciphertext: Uint8Array, keyRef: string): Promise<Uint8Array> }

/** Production adapter boundary. The provider owns key material; this service
 * only sends bytes over an authenticated TLS endpoint and fails closed on any
 * malformed or unsuccessful response. */
export class HttpMalwareScanner implements MalwareScanner {
  constructor(private readonly endpoint: string, private readonly token: string) {}
  async scan(document: Uint8Array) {
    const response = await fetch(this.endpoint, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ documentBase64: Buffer.from(document).toString('base64') }) });
    if (!response.ok) throw new Error('MALWARE_SCAN_PROVIDER_FAILED');
    const result = await response.json() as { clean?: boolean };
    if (result.clean !== true) throw new Error('MALWARE_SCAN_REJECTED');
    return { clean: true as const, scanner: 'production-http' };
  }
}
export class HttpEnvelopeEncryptionProvider implements EnvelopeEncryptionProvider {
  constructor(private readonly endpoint: string, private readonly token: string, private readonly keyRef: string) {}
  async encrypt(document: Uint8Array) {
    const response = await fetch(`${this.endpoint.replace(/\/$/, '')}/encrypt`, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ keyRef: this.keyRef, plaintextBase64: Buffer.from(document).toString('base64') }) });
    if (!response.ok) throw new Error('KMS_ENCRYPT_PROVIDER_FAILED');
    const result = await response.json() as { ciphertextBase64?: string; keyRef?: string };
    if (!result.ciphertextBase64 || !result.keyRef) throw new Error('KMS_ENCRYPT_RESPONSE_INVALID');
    return { ciphertext: Buffer.from(result.ciphertextBase64, 'base64'), keyRef: result.keyRef };
  }
  async decrypt(ciphertext: Uint8Array, keyRef: string) {
    if (keyRef !== this.keyRef) throw new Error('KMS_KEY_REFERENCE_MISMATCH');
    const response = await fetch(`${this.endpoint.replace(/\/$/, '')}/decrypt`, { method: 'POST', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ keyRef, ciphertextBase64: Buffer.from(ciphertext).toString('base64') }) });
    if (!response.ok) throw new Error('KMS_DECRYPT_PROVIDER_FAILED');
    const result = await response.json() as { plaintextBase64?: string };
    if (!result.plaintextBase64) throw new Error('KMS_DECRYPT_RESPONSE_INVALID');
    return Buffer.from(result.plaintextBase64, 'base64');
  }
}
export function createProductionKycProviders(env: Pick<Environment, 'APP_ENV'|'KMS_PROVIDER'|'KMS_ENDPOINT'|'KMS_AUTH_TOKEN'|'KMS_KEY_REF'|'MALWARE_SCANNER_PROVIDER'|'MALWARE_SCANNER_ENDPOINT'|'MALWARE_SCANNER_AUTH_TOKEN'>) {
  if (env.APP_ENV !== 'production') throw new Error('PRODUCTION_KYC_PROVIDERS_REQUIRE_PRODUCTION_ENV');
  if (env.KMS_PROVIDER !== 'http' || !env.KMS_ENDPOINT || !env.KMS_AUTH_TOKEN || !env.KMS_KEY_REF) throw new Error('KMS_PROVIDER_NOT_CONFIGURED');
  if (env.MALWARE_SCANNER_PROVIDER !== 'http' || !env.MALWARE_SCANNER_ENDPOINT || !env.MALWARE_SCANNER_AUTH_TOKEN) throw new Error('MALWARE_SCANNER_PROVIDER_NOT_CONFIGURED');
  return { kms: new HttpEnvelopeEncryptionProvider(env.KMS_ENDPOINT, env.KMS_AUTH_TOKEN, env.KMS_KEY_REF), scanner: new HttpMalwareScanner(env.MALWARE_SCANNER_ENDPOINT, env.MALWARE_SCANNER_AUTH_TOKEN) };
}
function developmentKey(value: string) { const key = Buffer.from(value, /^[0-9a-f]{64}$/i.test(value) ? 'hex' : 'base64'); if (key.length !== 32) throw new Error('KYC_DEV_ENCRYPTION_KEY_MUST_BE_256_BITS'); return key; }
export function encryptSyntheticKycDocument(plain: Uint8Array, keyMaterial: string) { const key = developmentKey(keyMaterial); const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', key, iv); const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]); const tag = cipher.getAuthTag(); return `${prefix}.${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`; }
export function decryptSyntheticKycDocument(encoded: string, keyMaterial: string) { const [version, ivText, tagText, ciphertextText] = encoded.split('.'); if (version !== prefix || !ivText || !tagText || !ciphertextText) throw new Error('KYC_CIPHERTEXT_INVALID'); const key = developmentKey(keyMaterial); const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivText, 'base64url')); decipher.setAuthTag(Buffer.from(tagText, 'base64url')); return Buffer.concat([decipher.update(Buffer.from(ciphertextText, 'base64url')), decipher.final()]); }
export class S3ObjectStore {
  private readonly client: S3Client;
  constructor(private readonly env: Pick<Environment, 'OBJECT_STORAGE_ENDPOINT'|'OBJECT_STORAGE_REGION'|'OBJECT_STORAGE_BUCKET'|'OBJECT_STORAGE_ACCESS_KEY_ID'|'OBJECT_STORAGE_SECRET_ACCESS_KEY'>) { if (!env.OBJECT_STORAGE_ENDPOINT || !env.OBJECT_STORAGE_BUCKET || !env.OBJECT_STORAGE_ACCESS_KEY_ID || !env.OBJECT_STORAGE_SECRET_ACCESS_KEY) throw new Error('OBJECT_STORAGE_CREDENTIALS_REQUIRED'); this.client = new S3Client({ endpoint: env.OBJECT_STORAGE_ENDPOINT, region: env.OBJECT_STORAGE_REGION || 'us-east-1', forcePathStyle: true, credentials: { accessKeyId: env.OBJECT_STORAGE_ACCESS_KEY_ID, secretAccessKey: env.OBJECT_STORAGE_SECRET_ACCESS_KEY } }); }
  async putQuarantined(key: string, body: Uint8Array, contentType = 'application/octet-stream') { if (!key.startsWith('quarantine/')) throw new Error('QUARANTINE_PREFIX_REQUIRED'); await this.client.send(new PutObjectCommand({ Bucket: this.env.OBJECT_STORAGE_BUCKET, Key: key, Body: body, ContentType: contentType, Metadata: { quarantine: 'true' } })); return key; }
  async get(key: string) { const result = await this.client.send(new GetObjectCommand({ Bucket: this.env.OBJECT_STORAGE_BUCKET, Key: key })); if (!result.Body) throw new Error('OBJECT_EMPTY'); return new Uint8Array(await result.Body.transformToByteArray()); }
  async delete(key: string) { await this.client.send(new DeleteObjectCommand({ Bucket: this.env.OBJECT_STORAGE_BUCKET, Key: key })); }
}
