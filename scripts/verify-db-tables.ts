import { createDatabase } from '@trustrail/db';
const { pool } = createDatabase();
try {
  const result = await pool.query("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name");
  console.log(JSON.stringify({ count: result.rowCount, tables: result.rows.map((row: { table_name: string }) => row.table_name) }));
} finally { await pool.end(); }
