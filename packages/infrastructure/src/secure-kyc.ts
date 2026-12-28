import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { Environment } from '@trustrail/config';

const prefix = 'v1';
const EICAR_MARKER = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
export function scanSyntheticKycDocument(plain: Uint8Array) { const text = Buffer.from(plain).toString('ascii'); if (text.includes(EICAR_MARKER)) throw new Error('MALWARE_SCAN_REJECTED'); return { clean: true, scanner: 'development-signature-guard' as const }; }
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
