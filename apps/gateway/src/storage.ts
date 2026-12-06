import { readFileSync } from 'node:fs';
import { Pool, type PoolConfig } from 'pg';
import { PostgresStorage, STORAGE_MIGRATIONS, type StorageConnection, type StorageTransaction } from '@embody/storage';

/** Code apps' schemas (one per app, each with its own NOLOGIN owner and LOGIN runtime role). */
export const APP_SCHEMAS = ['embody_kanban', 'embody_crm', 'embody_admin'] as const;
/** `caFile` is a PEM file path; `caText` (PEM, e.g. from a secret) wins when both are given. */
export function databaseConfig(connectionString: string, schema: string, caFile?: string, caText?: string): PoolConfig {
  if (!(APP_SCHEMAS as readonly string[]).includes(schema)) throw new Error('Invalid demo schema');
  const url = new URL(connectionString);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'options']) url.searchParams.delete(key);
  return { connectionString: url.toString(), max: 1, connectionTimeoutMillis: 15_000, idleTimeoutMillis: 10_000,
    options: `-c search_path=${schema},pg_catalog -c default_transaction_isolation=serializable`,
    ssl: local ? false : { rejectUnauthorized: true, ...(caText ? { ca: caText } : caFile ? { ca: readFileSync(caFile, 'utf8') } : {}) } };
}
export async function openRuntimeStorage(connectionString: string, schema: string, caFile?: string, caText?: string): Promise<StorageConnection> {
  const config = databaseConfig(connectionString, schema, caFile, caText);
  const check = new Pool(config);
  try {
    const { rows: [role] } = await check.query(`SELECT current_schema() AS schema,
      current_setting('default_transaction_isolation') AS isolation, rolsuper, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`);
    if (role.schema !== schema || role.isolation !== 'serializable' || role.rolsuper || role.rolbypassrls) throw new Error('Database runtime role/schema/isolation is unsafe');
    const { rows } = await check.query('SELECT version FROM embody_schema_migrations');
    if (STORAGE_MIGRATIONS.some(m => !rows.some(row => row.version === m.version))) throw new Error('Run demo schema migrations before starting');
    const owned = await check.query(`SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tableowner = current_user`, [schema]);
    if (owned.rowCount) throw new Error('Runtime role must not own application tables');
  } finally { await check.end(); }
  const adapter = new PostgresStorage(config);
  return { dialect: 'postgres', ensureSchema: async () => {}, close: () => adapter.close(),
    transaction: async <T>(orgId: string, callback: (tx: StorageTransaction) => Promise<T>) => {
      // Current plugins perform only transactional database work. Retry aborted
      // serializable transactions; no external side effects may be added here.
      for (let attempt = 0; ; attempt++) {
        try { return await adapter.transaction(orgId, callback); }
        catch (error) {
          const code = (error as { code?: string }).code;
          if (attempt >= 2 || !['40001', '40P01'].includes(code ?? '')) throw error;
        }
      }
    } };
}
