import pg from 'pg';
import Redis from 'ioredis';
import { Kafka } from 'kafkajs';
import { loadEnvironment, postgresSsl, withoutSslQueryOptions } from '@trustrail/config';

const e = loadEnvironment();
const report: Record<string, string> = {};
const sasl = e.KAFKA_SASL_USERNAME ? e.KAFKA_SASL_MECHANISM === 'scram-sha-256' ? { mechanism: 'scram-sha-256' as const, username: e.KAFKA_SASL_USERNAME, password: e.KAFKA_SASL_PASSWORD } : e.KAFKA_SASL_MECHANISM === 'scram-sha-512' ? { mechanism: 'scram-sha-512' as const, username: e.KAFKA_SASL_USERNAME, password: e.KAFKA_SASL_PASSWORD } : { mechanism: 'plain' as const, username: e.KAFKA_SASL_USERNAME, password: e.KAFKA_SASL_PASSWORD } : undefined;

if (e.DATABASE_URL) {
  const explicitSsl = Boolean(e.DATABASE_SSL_CA); const pool = new pg.Pool({ connectionString: explicitSsl ? withoutSslQueryOptions(e.DATABASE_URL) : e.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000, ...(explicitSsl ? { ssl: postgresSsl(e.DATABASE_SSL_CA) } : {}) });
  try { const result = await pool.query('SELECT 1 AS ok'); report.postgresSelect1 = result.rows[0]?.ok === 1 ? 'PASS' : 'FAIL'; } catch (error) { const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : error instanceof Error ? error.message : 'unknown'; report.postgresSelect1 = `BLOCKED:${code}`; } finally { await pool.end(); }
} else report.postgresSelect1 = 'BLOCKED:DATABASE_URL_REQUIRED';

if (e.REDIS_URL) {
  const redis = new Redis(e.REDIS_URL, { lazyConnect: true, connectTimeout: 5000, maxRetriesPerRequest: 1 });
  try { await redis.connect(); const key = `trustrail:live-test:${Date.now()}`; await redis.set(key, 'integration-ok', 'PX', 30_000); report.redis = (await redis.ping()) === 'PONG' && (await redis.get(key)) === 'integration-ok' && (await redis.pttl(key)) > 0 ? 'PASS' : 'FAIL'; await redis.del(key); } catch (error) { report.redis = `FAIL:${error instanceof Error ? error.message : 'unknown'}`; } finally { redis.disconnect(); }
} else report.redis = 'BLOCKED:REDIS_URL_REQUIRED';

if (e.KAFKA_BROKERS) {
  const kafkaOptions = { clientId: `${e.KAFKA_CLIENT_ID}-live-test`, brokers: e.KAFKA_BROKERS.split(',').map((v) => v.trim()), ssl: e.KAFKA_SECURITY_PROTOCOL.includes('SSL') ? { rejectUnauthorized: true, ...(e.KAFKA_TLS_CA ? { ca: [e.KAFKA_TLS_CA] } : {}) } : false, sasl, connectionTimeout: 5000, requestTimeout: 5000 };
  const admin = new Kafka(kafkaOptions).admin();
  const topic = `${e.KAFKA_TOPIC_PREFIX}.live-test.${Date.now()}`;
  try {
    await admin.connect(); await admin.fetchTopicMetadata(); report.kafkaMetadata = 'PASS';
    await admin.createTopics({ waitForLeaders: true, topics: [{ topic, numPartitions: 1, replicationFactor: e.KAFKA_REPLICATION_FACTOR }] });
    const producer = new Kafka(kafkaOptions).producer(); const consumer = new Kafka({ ...kafkaOptions, clientId: `${e.KAFKA_CLIENT_ID}-live-consumer` }).consumer({ groupId: `${e.KAFKA_GROUP_PREFIX}.live-test.${Date.now()}` });
    try { await producer.connect(); await consumer.connect(); await consumer.subscribe({ topic, fromBeginning: true }); const received = new Promise<boolean>((resolve, reject) => { const timer = setTimeout(() => resolve(false), 10_000); void consumer.run({ eachMessage: async ({ message }) => { if (message.value?.toString() === 'trustrail-live-test') { clearTimeout(timer); resolve(true); } } }).catch(reject); }); await producer.send({ topic, messages: [{ value: 'trustrail-live-test' }] }); report.kafkaProduceConsume = (await received) ? 'PASS' : 'FAIL'; } finally { await producer.disconnect().catch(() => undefined); await consumer.disconnect().catch(() => undefined); }
    const bad = new Kafka({ ...kafkaOptions, clientId: `${e.KAFKA_CLIENT_ID}-bad-credentials`, sasl: { mechanism: 'plain' as const, username: e.KAFKA_SASL_USERNAME, password: `${e.KAFKA_SASL_PASSWORD}-incorrect` } }).admin(); try { await bad.connect(); report.kafkaIncorrectCredentials = 'FAIL_ACCEPTED'; } catch { report.kafkaIncorrectCredentials = 'PASS_REJECTED'; } finally { await bad.disconnect().catch(() => undefined); }
  } catch (error) { report.kafkaMetadata = `FAIL:${error instanceof Error ? error.message : 'unknown'}`; } finally { await admin.deleteTopics({ topics: [topic] }).catch(() => undefined); await admin.disconnect().catch(() => undefined); }
} else { report.kafkaMetadata = 'BLOCKED:KAFKA_BROKERS_REQUIRED'; report.kafkaProduceConsume = 'BLOCKED'; report.kafkaIncorrectCredentials = 'BLOCKED'; }

console.log(JSON.stringify(report, null, 2));
if (Object.values(report).some((value) => value.startsWith('BLOCKED') || value.startsWith('FAIL'))) process.exitCode = 2;
