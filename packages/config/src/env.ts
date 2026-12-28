import { existsSync, readFileSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { resolve } from 'node:path';
import { z } from 'zod';
const bool = z.enum(['true', 'false']).transform((v) => v === 'true');
const integer = z.string().regex(/^\d+$/).transform(Number);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const uri = z.string().url();
export const environmentSchema = z.object({
  APP_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'), NODE_ENV: z.enum(['development', 'test', 'production']).default('development'), PORT: integer.default('3000'), LOG_LEVEL: z.enum(['debug','info','warn','error']).default('info'),
  CHAIN_ID: integer.default('11155111'), CHAIN_PROFILE: z.string().min(1), SEPOLIA_PROXY: address, SEPOLIA_IMPLEMENTATION: address, SEPOLIA_MULTISIG: address, SEPOLIA_TIMELOCK: address, SEPOLIA_USDT: address, SEPOLIA_USDC: address, SEPOLIA_RPC_URL: uri, SEPOLIA_RPC_URL_INDEPENDENT: uri.optional().or(z.literal('')), CHAIN_START_BLOCK: integer.optional().or(z.literal('')), CHAIN_CONFIRMATIONS: integer.default('5'), CHAIN_TRADING_ENABLED: bool.default('false'), CHAIN_BROADCAST_ENABLED: bool.default('false'), CHAIN_BROADCAST_APPROVAL: z.string().default(''), SIGNER_MODE: z.enum(['keystore', 'private_key']).default('keystore'),
  EXPECTED_DEFAULT_FEE_BPS: integer.default('20'), EXPECTED_MAX_FEE_BPS: integer.default('200'), EXPECTED_ORDER_EXPIRY_SECONDS: integer.default('1800'), EXPECTED_TIMELOCK_DELAY_SECONDS: integer.default('172800'), EXPECTED_TOKEN_DECIMALS: integer.default('6'), ESCROW_ABI_PATH: z.string().min(1), ESCROW_ABI_SHA256: z.string().length(64),
  DATABASE_URL: uri.optional().or(z.literal('')), DATABASE_MIGRATION_URL: uri.optional().or(z.literal('')), DATABASE_SSL_CA: z.string().default(''), DB_POOL_MAX: integer.default('5'), REDIS_URL: uri.optional().or(z.literal('')), KAFKA_BROKERS: z.string().default(''), KAFKA_CLIENT_ID: z.string().min(1), KAFKA_GROUP_PREFIX: z.string().min(1), KAFKA_TOPIC_PREFIX: z.string().min(1), KAFKA_SECURITY_PROTOCOL: z.string().default(''), KAFKA_SASL_MECHANISM: z.string().default(''), KAFKA_SASL_USERNAME: z.string().default(''), KAFKA_SASL_PASSWORD: z.string().default(''), KAFKA_TLS_CA: z.string().default(''), KAFKA_REPLICATION_FACTOR: integer.default('1'), KAFKA_MIN_ISR: integer.default('1'), KAFKA_AUTO_CREATE_TOPICS: bool.default('false'),
  PRIVY_APP_ID: z.string().default(''), PRIVY_APP_SECRET: z.string().default(''), SERVICE_AUTH_SECRET: z.string().default(''), ADMIN_MFA_SECRET: z.string().regex(/^[A-Z2-7]+=*$/).or(z.literal('')).default(''), GOOGLE_CLIENT_ID: z.string().default(''), GOOGLE_CLIENT_SECRET: z.string().default(''), GOOGLE_REFRESH_TOKEN: z.string().default(''), GOOGLE_CALENDAR_ID: z.string().default(''), OBJECT_STORAGE_ENDPOINT: uri.optional().or(z.literal('')), OBJECT_STORAGE_REGION: z.string().default(''), OBJECT_STORAGE_BUCKET: z.string().default(''), OBJECT_STORAGE_ACCESS_KEY_ID: z.string().default(''), OBJECT_STORAGE_SECRET_ACCESS_KEY: z.string().default(''), KMS_KEY_REF: z.string().default(''), KMS_PROVIDER: z.enum(['http']).or(z.literal('')).default(''), KMS_ENDPOINT: uri.optional().or(z.literal('')), KMS_AUTH_TOKEN: z.string().default(''), MALWARE_SCANNER_PROVIDER: z.enum(['http']).or(z.literal('')).default(''), MALWARE_SCANNER_ENDPOINT: uri.optional().or(z.literal('')), MALWARE_SCANNER_AUTH_TOKEN: z.string().default(''), KYC_DEV_ENCRYPTION_KEY: z.string().default(''), AI_ENABLED: bool.default('false'), AI_PROVIDER: z.string().default(''), AI_API_KEY: z.string().default(''), ADMISSION_SIGNER_REF: z.string().default(''), RELAYER_SIGNER_REF: z.string().default(''), ADMISSION_ROLE_SIGNER_REF: z.string().default(''), ADMISSION_SIGNER_PASSWORD: z.string().default(''), RELAYER_SIGNER_PASSWORD: z.string().default(''), ADMISSION_ROLE_SIGNER_PASSWORD: z.string().default(''), ADMISSION_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).or(z.literal('')).default(''), RELAYER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).or(z.literal('')).default(''), ADMISSION_ROLE_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).or(z.literal('')).default(''), RELAYER_MAX_GAS: integer.default('1000000'), RELAYER_MAX_FEE_GWEI: z.string().regex(/^\d+(\.\d+)?$/).default('5'), PII_FINGERPRINT_KEY: z.string().default('')
});
export type Environment = z.infer<typeof environmentSchema>;
let envLoaded = false;
function loadRootEnv() {
  if (envLoaded) return;
  const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '..', '.env'), resolve(process.cwd(), '..', '..', '.env')];
  const file = candidates.find((candidate) => existsSync(candidate));
  if (file) {
    loadEnvFile(file);
    const raw = readFileSync(file, 'utf8');
    for (const key of ['KAFKA_TLS_CA', 'DATABASE_SSL_CA']) {
      if (process.env[key]?.includes('\\n')) process.env[key] = process.env[key].replace(/\\n/g, '\n');
      const match = raw.match(new RegExp(`^${key}=(-----BEGIN CERTIFICATE-----[\\s\\S]*?-----END CERTIFICATE-----)`, 'm'));
      if (match && process.env[key]?.includes('BEGIN CERTIFICATE') && !process.env[key]?.includes('END CERTIFICATE')) process.env[key] = match[1].replace(/\r?\n/g, '\n');
    }
  }
  envLoaded = true;
}
export function loadEnvironment(source: NodeJS.ProcessEnv = process.env): Environment { loadRootEnv(); const result = environmentSchema.safeParse(source); if (!result.success) throw new Error(`Invalid environment: ${result.error.issues.map((i) => i.path.join('.')).join(', ')}`); return result.data; }
export function redactedEnvironment(env: Environment) { return { app: env.APP_ENV, chainId: env.CHAIN_ID, profile: env.CHAIN_PROFILE, tradingEnabled: env.CHAIN_TRADING_ENABLED, broadcastEnabled: env.CHAIN_BROADCAST_ENABLED, signerMode: env.SIGNER_MODE, databaseConfigured: Boolean(env.DATABASE_URL), redisConfigured: Boolean(env.REDIS_URL), kafkaConfigured: Boolean(env.KAFKA_BROKERS), providers: { privy: Boolean(env.PRIVY_APP_ID), google: Boolean(env.GOOGLE_CLIENT_ID), objectStore: Boolean(env.OBJECT_STORAGE_BUCKET) } }; }
