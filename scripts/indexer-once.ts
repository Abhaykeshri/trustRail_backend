import { createPersistentIndexer } from '@trustrail/chain';
import { createDatabase } from '@trustrail/db';
const { db, pool } = createDatabase();
try { const result = await createPersistentIndexer(db).scanOnce(); console.log(JSON.stringify({ fromBlock: result.fromBlock.toString(), toBlock: result.toBlock.toString(), events: result.events, reorg: result.reorg })); } finally { await pool.end(); }
