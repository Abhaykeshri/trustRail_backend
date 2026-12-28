import { preflight, createPersistentIndexer } from '@trustrail/chain';
import { createDatabase } from '@trustrail/db';
import { log } from '@trustrail/observability';

const result = await preflight();
log(result.ok ? 'info' : 'error', 'chain preflight completed', { ...result, head: result.head.toString() });
if (!result.ok) { process.exitCode = 1; } else {
  const { db, pool } = createDatabase();
  const indexer = createPersistentIndexer(db);
  let stopping = false;
  const stop = async () => { if (stopping) return; stopping = true; await pool.end(); process.exit(0); };
  process.once('SIGTERM', () => { void stop(); }); process.once('SIGINT', () => { void stop(); });
  while (!stopping) { try { const scan = await indexer.scanOnce(); log('info', 'chain indexer scan completed', { ...scan, fromBlock: scan.fromBlock.toString(), toBlock: scan.toBlock.toString() }); } catch (error) { log('error', 'chain indexer scan failed', { error: error instanceof Error ? error.message : String(error) }); } await new Promise((resolve) => setTimeout(resolve, 10_000)); }
}
