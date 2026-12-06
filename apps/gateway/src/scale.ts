import { AsyncLocalStorage } from 'node:async_hooks';
import { can } from '@embody-apps/platform';
import type { CatalogApp, CatalogWrite, CredentialWrite, GatewayStore, Workspace, WorkspaceCredential, WorkspaceSnapshot } from '@embody/gateway';
import type pg from 'pg';

/**
 * Catalog cache. The framework's workspace gateway reads `store.snapshot(workspace)` on every
 * request, and the Postgres store builds it from every app document (manifests included). Every
 * catalog or credential write bumps the workspace's revision in the same transaction, so a one-row
 * probe says whether the cached snapshot is still current; when it isn't, only the changed app
 * rows are read again. Revoking a credential or disabling an app is therefore seen by the very
 * next request, as before. See docs/gateway-at-scale.md, "Gateway to apps".
 */
export interface CatalogSource {
  /** The workspace revision, or null when the workspace doesn't exist. */
  revision(workspaceId: string): Promise<number | null>;
  /** Every app's id and catalog revision (small rows). */
  index(workspaceId: string): Promise<{ id: string; revision: number }[]>;
  /** Full documents of these apps. */
  apps(workspaceId: string, ids: readonly string[]): Promise<CatalogApp[]>;
}

/** The framework Postgres store's tables, read with the platform runtime role. */
export function postgresCatalogSource(pool: pg.Pool): CatalogSource {
  return {
    async revision(workspaceId) {
      const { rows } = await pool.query('SELECT revision FROM embody_platform_workspaces WHERE id=$1', [workspaceId]);
      return rows[0] ? Number(rows[0].revision) : null;
    },
    async index(workspaceId) {
      const { rows } = await pool.query(`SELECT id, (document->>'revision')::bigint AS revision FROM embody_platform_apps WHERE workspace_id=$1`, [workspaceId]);
      return rows.map(r => ({ id: r.id as string, revision: Number(r.revision) }));
    },
    async apps(workspaceId, ids) {
      // In batches, so a cold start of thousands of apps is many small reads, not one huge one.
      const found: CatalogApp[] = [];
      for (let i = 0; i < ids.length; i += 500) {
        const { rows } = await pool.query('SELECT document FROM embody_platform_apps WHERE workspace_id=$1 AND id = ANY($2)', [workspaceId, ids.slice(i, i + 500)]);
        for (const row of rows) found.push(row.document as CatalogApp);
      }
      return found;
    },
  };
}

export interface CacheStats { probes: number; reloads: number; rowsRead: number }

export class CachedGatewayStore implements GatewayStore {
  private readonly cache = new Map<string, { revision: number; apps: Map<string, CatalogApp>; snapshot: WorkspaceSnapshot }>();
  private readonly loading = new Map<string, Promise<WorkspaceSnapshot | null>>();
  readonly stats: CacheStats = { probes: 0, reloads: 0, rowsRead: 0 };
  constructor(private readonly inner: GatewayStore, private readonly source: CatalogSource) {}

  async snapshot(workspaceId: string): Promise<WorkspaceSnapshot | null> {
    this.stats.probes++;
    const revision = await this.source.revision(workspaceId);
    if (revision === null) { this.cache.delete(workspaceId); return null; }
    const cached = this.cache.get(workspaceId);
    if (cached?.revision === revision) return cached.snapshot;
    const key = `${workspaceId}@${revision}`;
    let pending = this.loading.get(key);
    if (!pending) {
      pending = this.reload(workspaceId, revision).finally(() => this.loading.delete(key));
      this.loading.set(key, pending);
    }
    return pending;
  }
  private async reload(workspaceId: string, revision: number) {
    this.stats.reloads++;
    const previous = this.cache.get(workspaceId)?.apps ?? new Map<string, CatalogApp>();
    const index = await this.source.index(workspaceId);
    const changed = index.filter(row => previous.get(row.id)?.revision !== row.revision).map(row => row.id);
    const fresh = await this.source.apps(workspaceId, changed);
    this.stats.rowsRead += fresh.length;
    const apps = new Map<string, CatalogApp>();
    for (const row of index) {
      const app = fresh.find(a => a.appId === row.id) ?? previous.get(row.id);
      if (app) apps.set(row.id, Object.freeze(app));
    }
    const snapshot: WorkspaceSnapshot = Object.freeze({ workspace: { id: workspaceId, revision },
      apps: Object.freeze([...apps.values()].sort((a, b) => a.appId.localeCompare(b.appId))) });
    const current = this.cache.get(workspaceId);
    if (!current || current.revision <= revision) this.cache.set(workspaceId, { revision, apps, snapshot });
    return snapshot;
  }
  createWorkspace(id: string): Promise<Workspace> { return this.inner.createWorkspace(id); }
  putApp(value: CatalogWrite, expected: number | null) { return this.inner.putApp(value, expected); }
  putCredential(value: CredentialWrite, expected: number | null) { return this.inner.putCredential(value, expected); }
  credential(workspaceId: string, hash: string) { return this.inner.credential(workspaceId, hash); }
  listCredentials(workspaceId: string) { return this.inner.listCredentials(workspaceId); }
  close() { return this.inner.close(); }
}

/**
 * MCP directory mode. An agent can't take every tool of thousands of apps, and the framework's
 * MCP `tools/list` has no paging. On the workspace-wide endpoint (`/w/<ws>/mcp`), a credential
 * that can call more than `limit` apps sees only the directory app (Admin: `catalog.search`,
 * `catalog.describe`) and the apps pinned on its credential (`principal.metadata.pinnedApps`,
 * catalog ids or names); every app keeps its own endpoint, `/w/<ws>/mcp/<app>`.
 *
 * The framework reads the credential and then the snapshot within one request, so the request's
 * path and credential are carried in an AsyncLocalStorage the HTTP server opens per request.
 */
export const requestScope = new AsyncLocalStorage<{ path: string; credential?: WorkspaceCredential }>();
export const WORKSPACE_MCP = /^\/w\/ws_[a-z0-9]{8,64}\/mcp\/?(?:\?.*)?$/;

export class McpDirectoryStore implements GatewayStore {
  constructor(private readonly inner: GatewayStore, private readonly options: { limit: number; directory: readonly string[] }) {}
  async credential(workspaceId: string, hash: string) {
    const found = await this.inner.credential(workspaceId, hash);
    const scope = requestScope.getStore();
    if (scope && found) scope.credential = found;
    return found;
  }
  async snapshot(workspaceId: string) {
    const snapshot = await this.inner.snapshot(workspaceId);
    const scope = requestScope.getStore();
    if (!snapshot || !scope?.credential || !WORKSPACE_MCP.test(scope.path)) return snapshot;
    const credential = scope.credential;
    const callable = snapshot.apps.filter(app => app.state !== 'deleted' && can(credential, app, 'app:call'));
    if (callable.length <= this.options.limit) return snapshot;
    const pinned = new Set((credential.principal.metadata?.['pinnedApps'] as string[] | undefined) ?? []);
    const keep = (app: CatalogApp) => this.options.directory.includes(app.registration.appId) || pinned.has(app.appId) || pinned.has(app.registration.appId);
    return { workspace: snapshot.workspace, apps: callable.filter(keep) };
  }
  createWorkspace(id: string) { return this.inner.createWorkspace(id); }
  putApp(value: CatalogWrite, expected: number | null) { return this.inner.putApp(value, expected); }
  putCredential(value: CredentialWrite, expected: number | null) { return this.inner.putCredential(value, expected); }
  listCredentials(workspaceId: string) { return this.inner.listCredentials(workspaceId); }
  close() { return this.inner.close(); }
}

/**
 * Per-app circuit breaker for calls to apps: after `failures` consecutive failures or timeouts
 * the app is refused at once for `openMs`, then one call is let through to try it again.
 */
export class Breakers {
  private readonly state = new Map<string, { failures: number; openUntil: number }>();
  constructor(private readonly options: { failures: number; openMs: number; now?: () => number } = { failures: 5, openMs: 30_000 }) {}
  private now() { return this.options.now?.() ?? Date.now(); }
  check(key: string) {
    const entry = this.state.get(key);
    if (entry && entry.openUntil > this.now()) throw new Error('This app is not answering; try again shortly');
  }
  success(key: string) { this.state.delete(key); }
  failure(key: string) {
    const entry = this.state.get(key) ?? { failures: 0, openUntil: 0 };
    entry.failures++;
    if (entry.failures >= this.options.failures) { entry.openUntil = this.now() + this.options.openMs; entry.failures = this.options.failures - 1; }
    this.state.set(key, entry);
  }
  isOpen(key: string) { return (this.state.get(key)?.openUntil ?? 0) > this.now(); }
}
