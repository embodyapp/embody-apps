import { readFileSync } from 'node:fs';
import { Pool, type PoolConfig } from 'pg';
import { ConflictError } from '@embody/core';
import { PostgresGatewayStore, type CatalogApp, type GatewayStore } from '@embody/gateway';

export const PLATFORM_SCHEMA = 'embody_platform';
const OWNER = `${PLATFORM_SCHEMA}_owner`;
const RUNTIME = `${PLATFORM_SCHEMA}_runtime`;
/** Stable catalog identities for the two bundled apps. */
export const DEMO_APPS = { kanban: 'app_kanban0001', crm: 'app_crm00001' } as const;
export const DEMO_RELEASE = 'rel_demo000001';
// Bundled hosts bind fixed loopback ports so every instance (including an old revision that is
// still draining during a deploy) registers identical endpoints.
export const DEMO_PORTS = { kanban: 18081, crm: 18082 } as const;
// Loopback app endpoints are allowed only because the gateway's fetch is restricted to bundled hosts.
const policy = { credentials: {}, allowPrivateEndpoints: true } as const;

const ident = (value: string) => '"' + value.replaceAll('"', '""') + '"';
const literal = (value: string) => "'" + value.replaceAll("'", "''") + "'";

export function platformConfig(connectionString: string, caFile?: string): PoolConfig {
  const url = new URL(connectionString);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  for (const key of ['sslmode', 'sslcert', 'sslkey', 'sslrootcert', 'options']) url.searchParams.delete(key);
  return { connectionString: url.toString(), max: 2, options: `-c search_path=${PLATFORM_SCHEMA},pg_catalog`,
    ssl: local ? false : { rejectUnauthorized: true, ...(caFile ? { ca: readFileSync(caFile, 'utf8') } : {}) } };
}

/** Runtime store. Fails closed unless the role is a restricted, non-owning platform runtime. */
export async function openPlatformStore(connectionString: string, caFile?: string): Promise<GatewayStore> {
  const config = platformConfig(connectionString, caFile);
  const check = new Pool({ ...config, max: 1 });
  try {
    const { rows: [role] } = await check.query(`SELECT current_schema() AS schema, rolsuper, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`);
    if (role.schema !== PLATFORM_SCHEMA || role.rolsuper || role.rolbypassrls) throw new Error('Platform runtime role/schema is unsafe');
    const owned = await check.query('SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tableowner = current_user', [PLATFORM_SCHEMA]);
    if (owned.rowCount) throw new Error('Platform runtime role must not own platform tables');
    const tables = await check.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'embody_platform_%'", [PLATFORM_SCHEMA]);
    if (tables.rows[0].n !== 3) throw new Error('Run the platform migration before starting');
  } finally { await check.end(); }
  return new PostgresGatewayStore(config, policy);
}

/** Admin-run, idempotent: schema + owner/runtime roles, platform tables, runtime DML grants only. */
export async function provisionPlatform(admin: PoolConfig, runtimePassword: string) {
  const pool = new Pool({ ...admin, max: 1 });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows: [administrator] } = await client.query('SELECT current_user AS name');
      for (const [role, attributes] of [[OWNER, 'NOLOGIN'], [RUNTIME, `LOGIN PASSWORD ${literal(runtimePassword)}`]]) {
        const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
        if (!found.rowCount) await client.query(`CREATE ROLE ${ident(role)} ${attributes} NOSUPERUSER NOBYPASSRLS NOINHERIT`);
      }
      await client.query(`GRANT ${ident(OWNER)} TO ${ident(administrator.name)}`);
      const existing = await client.query('SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = $1', [PLATFORM_SCHEMA]);
      if (existing.rowCount && existing.rows[0].owner !== OWNER) throw new Error('Existing platform schema has an unexpected owner; refusing to change it');
      await client.query(`CREATE SCHEMA IF NOT EXISTS ${ident(PLATFORM_SCHEMA)} AUTHORIZATION ${ident(OWNER)}`);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  } finally { await pool.end(); }
  // Migrate into the platform schema as the admin, then hand the tables to the owner role.
  // Only search_path is passed as a startup option: Supabase's pooler drops a startup `role`.
  const store = new PostgresGatewayStore({ ...admin, max: 1,
    options: `-c search_path=${PLATFORM_SCHEMA},pg_catalog` }, policy);
  try { await store.migrate(); } finally { await store.close(); }
  const grants = new Pool({ ...admin, max: 1 });
  try {
    const tables = (await grants.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'embody_platform_%' ORDER BY 1", [PLATFORM_SCHEMA])).rows;
    if (tables.length !== 3) throw new Error(`Expected 3 platform tables in ${PLATFORM_SCHEMA}, found ${tables.length}`);
    for (const { tablename } of tables)
      await grants.query(`ALTER TABLE ${ident(PLATFORM_SCHEMA)}.${ident(tablename)} OWNER TO ${ident(OWNER)}`);
    await grants.query(`SET ROLE ${ident(OWNER)};
      REVOKE ALL ON SCHEMA ${ident(PLATFORM_SCHEMA)} FROM PUBLIC;
      REVOKE ALL ON ALL TABLES IN SCHEMA ${ident(PLATFORM_SCHEMA)} FROM PUBLIC;
      GRANT USAGE ON SCHEMA ${ident(PLATFORM_SCHEMA)} TO ${ident(RUNTIME)};
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${ident(PLATFORM_SCHEMA)} TO ${ident(RUNTIME)};
      RESET ROLE;
      ALTER ROLE ${ident(RUNTIME)} SET search_path TO ${ident(PLATFORM_SCHEMA)}, pg_catalog;`);
    const owners = (await grants.query<{ tableowner: string }>(
      "SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = $1", [PLATFORM_SCHEMA])).rows;
    if (owners.length !== 1 || owners[0]!.tableowner !== OWNER) throw new Error('Platform tables are not owned by the platform owner role');
  } finally { await grants.end(); }
}

/**
 * Admin-run, one transaction per app schema: moves rows from the legacy org id to the workspace
 * id (hosted mode requires orgId === workspaceId). Refuses if the target id already has rows.
 */
export async function renameOrg(admin: PoolConfig, from: string, to: string) {
  const pool = new Pool({ ...admin, max: 1 });
  const report: Record<string, Record<string, number>> = {};
  try {
    const client = await pool.connect();
    try {
      for (const schema of ['embody_kanban', 'embody_crm']) {
        await client.query('BEGIN');
        try {
          await client.query(`SET LOCAL ROLE ${ident(`${schema}_owner`)}`);
          const { rows: tables } = await client.query<{ table_name: string }>(
            `SELECT table_name FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'org_id' ORDER BY table_name`, [schema]);
          report[schema] = {};
          for (const { table_name } of tables) {
            const qualified = `${ident(schema)}.${ident(table_name)}`;
            const before = await client.query(`SELECT count(*)::int AS n FROM ${qualified} WHERE org_id = $1`, [from]);
            // Re-running after a completed rename is a no-op; merging two orgs' data is refused.
            if (before.rows[0].n) {
              const clash = await client.query(`SELECT count(*)::int AS n FROM ${qualified} WHERE org_id = $1`, [to]);
              if (clash.rows[0].n) throw new Error(`${schema}.${table_name} already has rows for ${to}; refusing to merge`);
            }
            const updated = await client.query(`UPDATE ${qualified} SET org_id = $2 WHERE org_id = $1`, [from, to]);
            if (updated.rowCount !== before.rows[0].n) throw new Error(`${schema}.${table_name} row count changed during rename`);
            report[schema]![table_name] = updated.rowCount ?? 0;
          }
          await client.query('COMMIT');
        } catch (error) { await client.query('ROLLBACK'); throw error; }
      }
    } finally { client.release(); }
  } finally { await pool.end(); }
  return report;
}

export interface BundledRegistration {
  protocolVersion: 1; appId: string; version: string; endpoint: string; healthCheckUrl: string;
  manifest: CatalogApp['registration']['manifest'];
}

/**
 * Called on every boot. Adds a bundled app to the catalog the first time (enabled), otherwise
 * refreshes its registration (endpoint + manifest) and keeps its state, so a disabled app stays
 * disabled. Writes nothing when unchanged. A deleted app is never brought back.
 */
export async function syncCatalog(store: GatewayStore, workspaceId: string, registrations: readonly BundledRegistration[]) {
  for (const registration of registrations) {
    const catalogId = DEMO_APPS[registration.appId as keyof typeof DEMO_APPS];
    if (!catalogId) throw new Error(`No catalog identity for bundled app ${registration.appId}`);
    for (let attempt = 0; ; attempt++) {
      const snapshot = await store.snapshot(workspaceId);
      if (!snapshot) throw new Error(`Workspace ${workspaceId} is not provisioned`);
      const current = snapshot.apps.find(app => app.appId === catalogId);
      if (current?.state === 'deleted') throw new Error(`App ${catalogId} was deleted; refusing to re-register it`);
      if (current && JSON.stringify(current.registration) === JSON.stringify(registration)) break;
      try {
        await store.putApp({ workspaceId, appId: catalogId, registration,
          activeRelease: current?.activeRelease ?? DEMO_RELEASE, state: current?.state ?? 'ready' }, current?.revision ?? null);
        break;
      } catch (error) {
        if (!(error instanceof ConflictError) || attempt >= 2) throw error;
      }
    }
  }
}
