import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Pool, type PoolConfig } from 'pg';
import { ConflictError, stableStringify } from '@embody/core';
import { PostgresGatewayStore, type CatalogApp, type GatewayStore } from '@embody/gateway';
import { activate, addRevision, appendRelease, markLive, updateRelease, PostgresReleaseStore, RELEASES_MIGRATION, RELEASES_TABLE, sha256, type ReleaseSource, type Stores } from '@embody-apps/platform';

export const PLATFORM_SCHEMA = 'embody_platform';
const OWNER = `${PLATFORM_SCHEMA}_owner`;
const RUNTIME = `${PLATFORM_SCHEMA}_runtime`;
/** Stable catalog identities for the two bundled apps. */
export const DEMO_APPS = { kanban: 'app_kanban0001', crm: 'app_crm00001', admin: 'app_admin0001' } as const;
/** The release id every bundled app shared before release tracking; kept in the log as their v1. */
export const DEMO_RELEASE = 'rel_demo000001';
// Bundled hosts bind fixed loopback ports so every instance (including an old revision that is
// still draining during a deploy) registers identical endpoints.
export const DEMO_PORTS = { kanban: 18081, crm: 18082, admin: 18083 } as const;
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
export async function openPlatformStore(connectionString: string, caFile?: string,
  /** Hosted without bundled apps: catalog writes accept public endpoints only (HTTPS services). */
  endpoints: { allowPrivateEndpoints: boolean } = policy): Promise<GatewayStore> {
  const config = platformConfig(connectionString, caFile);
  const check = new Pool({ ...config, max: 1 });
  try {
    const { rows: [role] } = await check.query(`SELECT current_schema() AS schema, rolsuper, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`);
    if (role.schema !== PLATFORM_SCHEMA || role.rolsuper || role.rolbypassrls) throw new Error('Platform runtime role/schema is unsafe');
    const owned = await check.query('SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tableowner = current_user', [PLATFORM_SCHEMA]);
    if (owned.rowCount) throw new Error('Platform runtime role must not own platform tables');
    const tables = await check.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'embody_platform_%'", [PLATFORM_SCHEMA]);
    const log = await check.query('SELECT 1 FROM pg_tables WHERE schemaname = $1 AND tablename = $2', [PLATFORM_SCHEMA, RELEASES_TABLE]);
    if (tables.rows[0].n !== 3 || !log.rowCount) throw new Error('Run the platform migration (configure-hosted.mjs platform) before starting');
  } finally { await check.end(); }
  return new PostgresGatewayStore(config, { credentials: {}, allowPrivateEndpoints: endpoints.allowPrivateEndpoints });
}
/** The release log and the catalog cache's probe pool, on the same platform connection. */
export function openPlatformExtras(connectionString: string, caFile?: string) {
  const config = platformConfig(connectionString, caFile);
  return { releases: new PostgresReleaseStore(config), probe: new Pool({ ...config, max: 2 }) };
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
  const releases = new Pool({ ...admin, max: 1, options: `-c search_path=${PLATFORM_SCHEMA},pg_catalog` });
  try { await releases.query(RELEASES_MIGRATION); } finally { await releases.end(); }
  const grants = new Pool({ ...admin, max: 1 });
  try {
    const tables = (await grants.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = $1 AND (tablename LIKE 'embody_platform_%' OR tablename = $2) ORDER BY 1", [PLATFORM_SCHEMA, RELEASES_TABLE])).rows;
    if (tables.length !== 4) throw new Error(`Expected 4 platform tables in ${PLATFORM_SCHEMA}, found ${tables.length}`);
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
export interface BundledApp {
  registration: BundledRegistration;
  /** `sha256:` of the app's built code; without it the manifest's hash stands in. */
  digest?: string;
  source: Extract<ReleaseSource, 'bundled' | 'hosted'>;
  /** The gateway image digest, when known (hosted). */
  image?: string;
  /** Digest of the app's kept source (code apps editable in Admin), stored on its release. */
  sourceDigest?: string;
  /** Who published this build and why (a code edit or rollback in Admin); used for a new release. */
  note?: { createdBy: string; changes: string[] };
}
const manifestHash = (manifest: unknown) => sha256(stableStringify(manifest));
/** A bundled build's release id is derived from its digest, so every instance booting it agrees. */
const bundledReleaseId = (catalogId: string, digest: string) =>
  `rel_${createHash('sha256').update(`${catalogId}:${digest}`).digest('hex').slice(0, 16)}`;
/** Actions added and removed between two manifests, in words. */
function manifestChanges(before: BundledRegistration['manifest'] | undefined, after: BundledRegistration['manifest']) {
  if (!before) return ['First tracked version'];
  const was = new Set(Object.keys(before.actions)), now = new Set(Object.keys(after.actions));
  const added = [...now].filter(a => !was.has(a)), removed = [...was].filter(a => !now.has(a));
  const changes = [...added.map(a => `Added ${a}`), ...removed.map(a => `Removed ${a}`)].slice(0, 50);
  return changes.length ? changes : ['New build'];
}

/**
 * Called on every boot. Adds a bundled app to the catalog the first time (enabled), otherwise
 * refreshes its registration (endpoint + manifest) and keeps its state, so a disabled app stays
 * disabled. A deleted app is never brought back.
 *
 * Releases: a build digest the log hasn't seen is a new release (vN+1) and becomes the active one;
 * the same digest again is another revision of its release. The catalog's old shared
 * `rel_demo000001` is kept in the log as v1, "before release tracking".
 */
export async function syncCatalog(stores: Stores, workspaceId: string, apps: readonly BundledApp[], at = new Date().toISOString()) {
  const { store, releases } = stores;
  for (const app of apps) {
    const { registration } = app;
    const catalogId = DEMO_APPS[registration.appId as keyof typeof DEMO_APPS];
    if (!catalogId) throw new Error(`No catalog identity for bundled app ${registration.appId}`);
    const digest = app.digest ?? manifestHash(registration.manifest);
    for (let attempt = 0; ; attempt++) {
      const snapshot = await store.snapshot(workspaceId);
      if (!snapshot) throw new Error(`Workspace ${workspaceId} is not provisioned`);
      const current = snapshot.apps.find(a => a.appId === catalogId) ?? null;
      if (current?.state === 'deleted') throw new Error(`App ${catalogId} was deleted; refusing to re-register it`);
      const latest = await releases.latest(workspaceId, catalogId);
      if (!latest && current?.activeRelease) {
        await appendRelease(releases, workspaceId, catalogId, { releaseId: current.activeRelease, version: 1, state: 'kept',
          name: registration.appId, title: null, source: app.source, artifact: { kind: 'bundle', digest: 'unknown' },
          manifestHash: manifestHash(current.registration.manifest), runner: { provider: 'gateway-image' },
          migrations: { remap: [], clear: [], deleted: [] }, changes: ['Before release tracking'], baseReleaseId: null,
          createdBy: 'gateway', createdAt: at, ref: {}, registration: current.registration }, at);
      }
      const id = bundledReleaseId(catalogId, digest);
      const known = await releases.get(workspaceId, catalogId, id);
      const previous = known ? null : await releases.latest(workspaceId, catalogId);
      const release = known
        ? await addRevision(releases, workspaceId, catalogId, id, at, app.note ? `${app.note.changes[0] ?? 'boot'} (${app.note.createdBy})` : app.image ? `image ${app.image}` : 'boot')
          .then(r => app.sourceDigest && !r.ref.source ? updateRelease(releases, workspaceId, catalogId, id, () => ({ ref: { ...r.ref, source: app.sourceDigest } })) : r)
        : await appendRelease(releases, workspaceId, catalogId, { releaseId: id, name: registration.appId,
            title: (registration.manifest as { app?: { title?: string } }).app?.title ?? null, source: app.source,
            artifact: { kind: 'bundle', digest, ...(app.image ? { runtime: app.image } : {}) },
            manifestHash: manifestHash(registration.manifest), runner: { provider: 'gateway-image' },
            migrations: { remap: [], clear: [], deleted: [] },
            changes: [...(app.note?.changes ?? []), ...manifestChanges(previous?.registration?.manifest, registration.manifest)
              .filter(c => !(app.note && c === 'New build'))].slice(0, 60),
            baseReleaseId: previous?.releaseId ?? null, createdBy: app.note?.createdBy ?? 'gateway', createdAt: at,
            ref: app.sourceDigest ? { source: app.sourceDigest } : {}, registration }, at);
      // Key order can change in a JSON column, so compare canonical JSON.
      if (current && current.activeRelease === release.releaseId && stableStringify(current.registration) === stableStringify(registration)) {
        await markLive(releases, workspaceId, catalogId, release.releaseId, at, registration);
        break;
      }
      try {
        await activate(stores, { workspaceId, appId: catalogId, current }, release, registration, at, current?.state ?? 'ready');
        break;
      } catch (error) {
        if (!(error instanceof ConflictError) || attempt >= 2) throw error;
      }
    }
  }
}
