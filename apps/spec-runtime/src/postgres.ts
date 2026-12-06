import pg from 'pg';
import { PostgresStorage, STORAGE_MIGRATIONS, type StorageConnection, type StorageTransaction } from '@embody/storage';

/** Per-app schema names: the catalog app id, e.g. `app_ab12cd34ef56`. */
export const APP_SCHEMA = /^app_[a-z0-9]{8,64}$/;
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * Pool settings for one app's runtime role: its schema first on the search path, serializable
 * transactions, and verified TLS unless the database is on this machine. `ca` is a PEM bundle
 * (managed Postgres such as Supabase signs with its own CA).
 */
export function runtimePoolConfig(connectionString: string, schema: string, ca?: string): pg.PoolConfig {
  if (!APP_SCHEMA.test(schema)) throw new Error('Invalid app schema name');
  const url = new URL(connectionString);
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'options']) url.searchParams.delete(key);
  const local = LOOPBACK.includes(url.hostname) || url.searchParams.has('host');
  return { connectionString: url.toString(), max: 3, connectionTimeoutMillis: 15_000, idleTimeoutMillis: 10_000,
    options: `-c search_path=${schema},pg_catalog -c default_transaction_isolation=serializable`,
    ssl: local ? false : { rejectUnauthorized: true, ...(ca ? { ca } : {}) } };
}

/**
 * Opens the app's storage as its runtime role and refuses to start when that role could do more
 * than read and write its own rows: superuser, BYPASSRLS, owning tables, or missing migrations.
 */
export async function openRuntimeStorage(connectionString: string, schema: string, ca?: string): Promise<StorageConnection> {
  const config = runtimePoolConfig(connectionString, schema, ca);
  const check = new pg.Pool({ ...config, max: 1 });
  try {
    const { rows: [role] } = await check.query(`SELECT current_schema() AS schema,
      current_setting('default_transaction_isolation') AS isolation, rolsuper, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`);
    if (role.schema !== schema || role.isolation !== 'serializable' || role.rolsuper || role.rolbypassrls)
      throw new Error('The database runtime role, schema or isolation is unsafe');
    const { rows } = await check.query('SELECT version FROM embody_schema_migrations');
    if (STORAGE_MIGRATIONS.some(m => !rows.some(row => row.version === m.version))) throw new Error('The app schema is not migrated');
    const owned = await check.query('SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tableowner = current_user', [schema]);
    if (owned.rowCount) throw new Error('The runtime role must not own the app tables');
  } finally { await check.end(); }
  const adapter = new PostgresStorage(config);
  let closing: Promise<void> | undefined;
  // The kernel closes its storage on stop; whoever opened it may close it too.
  return { dialect: 'postgres', ensureSchema: async () => {}, close: () => (closing ??= adapter.close()),
    transaction: async <T>(orgId: string, callback: (tx: StorageTransaction) => Promise<T>) => {
      // Spec apps do only transactional database work, so aborted serializable transactions retry.
      for (let attempt = 0; ; attempt++) {
        try { return await adapter.transaction(orgId, callback); }
        catch (error) {
          const code = (error as { code?: string }).code;
          if (attempt >= 2 || !['40001', '40P01'].includes(code ?? '')) throw error;
        }
      }
    } };
}

const ident = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";
export const appRoles = (schema: string) => ({ owner: `${schema}_owner`, runtime: `${schema}_runtime` });

/** Admin connection settings: verified TLS unless local, as for the runtime. */
export function adminPoolConfig(connectionString: string, ca?: string): pg.PoolConfig {
  const url = new URL(connectionString);
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'options']) url.searchParams.delete(key);
  const local = LOOPBACK.includes(url.hostname) || url.searchParams.has('host');
  return { connectionString: url.toString(), max: 1, connectionTimeoutMillis: 15_000,
    ssl: local ? false : { rejectUnauthorized: true, ...(ca ? { ca } : {}) } };
}

/**
 * Admin-run and idempotent, one transaction: the app's schema owned by a NOLOGIN owner role,
 * the storage migrations run as that owner, and a LOGIN runtime role with table DML only
 * (row-level security stays in force). Returns the runtime role's connection URL; a
 * pooler-style user suffix (`user.project`, as Supabase uses) is carried over from the admin URL.
 */
export async function provisionAppDatabase(adminUrl: string, schema: string, runtimePassword: string, ca?: string,
  /** The role already has this password (a stored secret holds it): don't set it again. Re-setting
   * makes a new SCRAM verifier, which a pooler such as Supavisor may not pick up at once, so new
   * logins of a new release could fail while it still caches the old one. */
  options: { keepPassword?: boolean } = {}) {
  if (!APP_SCHEMA.test(schema)) throw new Error('Invalid app schema name');
  const { owner, runtime } = appRoles(schema);
  const pool = new pg.Pool(adminPoolConfig(adminUrl, ca));
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [administrator] } = await client.query('SELECT current_user AS name');
      let created = false;
      for (const [role, attributes] of [[owner, 'NOLOGIN'], [runtime, 'LOGIN']] as const) {
        const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
        if (!found.rowCount) await client.query(`CREATE ROLE ${ident(role)} ${attributes} NOSUPERUSER NOBYPASSRLS NOINHERIT`);
        if (!found.rowCount && role === runtime) created = true;
      }
      // Set unless a stored secret already holds it, so a resumed publish always matches that secret.
      if (!options.keepPassword || created) await client.query(`ALTER ROLE ${ident(runtime)} PASSWORD ${literal(runtimePassword)}`);
      await client.query(`GRANT ${ident(owner)} TO ${ident(administrator.name)}`);
      const existing = await client.query('SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1', [schema]);
      if (existing.rowCount && existing.rows[0].owner !== owner) throw new Error('The app schema has an unexpected owner; refusing to change it');
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${ident(schema)} AUTHORIZATION ${ident(owner)}`);
      await client.query(`COMMENT ON SCHEMA ${ident(schema)} IS ${literal(`embody-app=${schema}`)}`);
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
      await client.query('RESET ROLE');
      await client.query(`ALTER ROLE ${ident(runtime)} SET search_path TO ${ident(schema)}, pg_catalog`);
      await client.query(`ALTER ROLE ${ident(runtime)} SET default_transaction_isolation TO 'serializable'`);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } finally { await pool.end(); }
  const url = new URL(adminUrl);
  const user = decodeURIComponent(url.username);
  const suffix = user.includes('.') ? `.${user.split('.').slice(1).join('.')}` : '';
  url.username = encodeURIComponent(`${runtime}${suffix}`);
  url.password = encodeURIComponent(runtimePassword);
  return url.toString();
}

/** Admin-run and idempotent: drops the app's schema with its data, then both roles. */
export async function dropAppDatabase(adminUrl: string, schema: string, ca?: string) {
  if (!APP_SCHEMA.test(schema)) throw new Error('Invalid app schema name');
  const { owner, runtime } = appRoles(schema);
  const pool = new pg.Pool(adminPoolConfig(adminUrl, ca));
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DROP SCHEMA IF EXISTS ${ident(schema)} CASCADE`);
      for (const role of [runtime, owner]) {
        const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
        if (!found.rowCount) continue;
        // Managed Postgres admins (Supabase, Cloud SQL) aren't superusers: they need membership
        // to drop a role's objects. The admin created both roles, so it may grant them to itself.
        await client.query(`GRANT ${ident(role)} TO CURRENT_USER`);
        await client.query(`DROP OWNED BY ${ident(role)}`);
        await client.query(`DROP ROLE ${ident(role)}`);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } finally { await pool.end(); }
}
