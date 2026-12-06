import { Pool, type PoolConfig } from 'pg';
import { STORAGE_MIGRATIONS } from '@embody/storage';

const ident = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
/** Admin-run, idempotent: each named app's schema, NOLOGIN owner, LOGIN runtime role (DML only) and storage migrations. */
export async function provisionDatabase(admin: PoolConfig, passwords: Partial<Record<'kanban' | 'crm' | 'admin', string>>) {
  const pool = new Pool({ ...admin, max: 1 });
  try {
    const client = await pool.connect();
    try {
      for (const name of (['kanban', 'crm', 'admin'] as const).filter(n => passwords[n])) {
        const schema = `embody_${name}`;
        const owner = `${schema}_owner`;
        const runtime = `${schema}_runtime`;
        await client.query('BEGIN');
        try {
          const { rows: [administrator] } = await client.query('SELECT current_user AS name');
          for (const [role, attributes] of [[owner, 'NOLOGIN'], [runtime, `LOGIN PASSWORD ${literal(passwords[name]!)}`]]) {
            const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
            if (!found.rowCount) await client.query(`CREATE ROLE ${ident(role)} ${attributes} NOSUPERUSER NOBYPASSRLS NOINHERIT`);
          }
          await client.query(`GRANT ${ident(owner)} TO ${ident(administrator.name)}`);
          const existing = await client.query('SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1', [schema]);
          if (existing.rowCount && existing.rows[0].owner !== owner) throw new Error('Existing schema has an unexpected owner; refusing to change it');
          await client.query(`CREATE SCHEMA IF NOT EXISTS ${ident(schema)} AUTHORIZATION ${ident(owner)}`);
          await client.query(`SET LOCAL ROLE ${ident(owner)}`);
          await client.query(`SET LOCAL search_path TO ${ident(schema)}, pg_catalog`);
          await client.query('CREATE TABLE IF NOT EXISTS embody_schema_migrations (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL)');
          for (const migration of STORAGE_MIGRATIONS) {
            const found = await client.query('SELECT 1 FROM embody_schema_migrations WHERE version = $1', [migration.version]);
            if (found.rowCount) continue;
            await client.query(migration.postgres);
            await client.query('INSERT INTO embody_schema_migrations (version, applied_at) VALUES ($1, now())', [migration.version]);
          }
          await client.query(`REVOKE ALL ON SCHEMA ${ident(schema)} FROM PUBLIC`);
          await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${ident(schema)} FROM PUBLIC`);
          await client.query(`GRANT USAGE ON SCHEMA ${ident(schema)} TO ${ident(runtime)}`);
          await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${ident(schema)} TO ${ident(runtime)}`);
          await client.query(`RESET ROLE`);
          // Session pooling is required until these settings are verified for any
          // alternate pooler. Startup options reinforce this at the app boundary.
          await client.query(`ALTER ROLE ${ident(runtime)} SET search_path TO ${ident(schema)}, pg_catalog`);
          await client.query(`ALTER ROLE ${ident(runtime)} SET default_transaction_isolation TO 'serializable'`);
          await client.query('COMMIT');
        } catch (error) { await client.query('ROLLBACK'); throw error; }
      }
    } finally { client.release(); }
  } finally { await pool.end(); }
}
