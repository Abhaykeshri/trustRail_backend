import Redis from 'ioredis';
import { loadEnvironment } from '@trustrail/config';

let client: Redis | null | undefined;
export function redisClient() {
  if (client !== undefined) return client;
  const url = loadEnvironment().REDIS_URL;
  if (!url) { client = null; return client; }
  client = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 1, enableOfflineQueue: false });
  return client;
}
export function securityRedis() {
  const redis = redisClient();
  if (!redis) return null;
  return {
    incr: (key: string) => redis.incr(key),
    expire: (key: string, seconds: number) => redis.expire(key, seconds),
    set: (key: string, value: string, _mode: 'NX', _expiry: 'EX', seconds: number) => redis.set(key, value, 'EX', seconds, 'NX')
  };
}

export async function getCachedJson<T>(key: string): Promise<T | null> {
  try { const value = redisClient(); if (!value) return null; const raw = await value.get(key); return raw ? JSON.parse(raw) as T : null; } catch { return null; }
}

export async function setCachedJson(key: string, value: unknown, ttlSeconds: number) {
  try { const redis = redisClient(); if (redis) await redis.set(key, JSON.stringify(value), 'EX', ttlSeconds); } catch { /* cache is disposable; PostgreSQL remains authoritative */ }
}

export async function invalidateCache(key: string) {
  try { const redis = redisClient(); if (redis) await redis.del(key); } catch { /* cache is disposable */ }
}
