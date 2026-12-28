import { randomUUID } from 'node:crypto';
import { loadEnvironment } from '@trustrail/config';
import { S3ObjectStore } from '@trustrail/infrastructure/secure-kyc';
const env = loadEnvironment();
if (!env.OBJECT_STORAGE_ENDPOINT || !env.OBJECT_STORAGE_BUCKET || !env.OBJECT_STORAGE_ACCESS_KEY_ID || !env.OBJECT_STORAGE_SECRET_ACCESS_KEY) throw new Error('OBJECT_STORAGE_CREDENTIALS_REQUIRED');
const store = new S3ObjectStore(env); const key = `quarantine/delete-test-${randomUUID()}.bin`;
try { await store.putQuarantined(key, new Uint8Array([1, 2, 3])); await store.delete(key); try { await store.get(key); console.log(JSON.stringify({ storageDeletion: 'FAIL_DELETED_OBJECT_STILL_READABLE' })); process.exitCode = 2; } catch { console.log(JSON.stringify({ storageDeletion: 'PASS_DELETE_READ_REJECTED' })); } } finally { await store.delete(key).catch(() => undefined); }
