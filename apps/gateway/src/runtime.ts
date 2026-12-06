import { createServer } from 'node:http';
import { Kernel } from '@embody/core';
import { gatewayJwtVerifier } from '@embody/auth';
import { compileHostPresentation, createHost, type AppDefinition } from '@embody/host';
import { createWorkspaceGateway, FixedWindowRateLimiter, jsonLineAuditSink, type GatewayStore } from '@embody/gateway';
import type { StorageConnection } from '@embody/storage';
import { appKeyBytes, gatewayTokenOrg, MemoryReleaseStore, resignHeaders, type ReleaseSource, type ReleaseStore } from '@embody-apps/platform';
import { syncCatalog, type BundledRegistration } from './platform.js';
import { registerCatalogRoutes } from './catalog-api.js';
import { Breakers, CachedGatewayStore, McpDirectoryStore, requestScope, type CatalogSource } from './scale.js';

export interface DemoApp {
  definition: AppDefinition; storage: StorageConnection; port?: number;
  /** `sha256:` of the app's built code (`treeDigest(dist)`); a new digest is a new release. */
  digest?: string;
  /** Kept source digest and publish note, for code apps edited in Admin (see BundledApp). */
  source?: string;
  note?: { createdBy: string; changes: string[] };
}

/**
 * SQLite allows one transaction at a time and rejects an overlapping one. Outbox work runs inside a
 * transaction during requests, and some of it is slow (a publish step calling a cloud API), so
 * requests to the same app wait their turn instead of failing. Postgres storages are unchanged.
 */
export function queueTransactions(storage: StorageConnection): StorageConnection {
  if (storage.dialect !== 'sqlite') return storage;
  let tail: Promise<unknown> = Promise.resolve();
  return {
    dialect: storage.dialect,
    ensureSchema: () => storage.ensureSchema(),
    close: () => storage.close(),
    transaction: (orgId, callback) => {
      const run = tail.then(() => storage.transaction(orgId, callback));
      tail = run.catch(() => undefined);
      return run;
    },
  };
}

/** Deadline for one call to an app (the hosted profile's request deadline). */
export const APP_CALL_TIMEOUT_MS = 60_000;

/**
 * Hosted profile: one workspace, bundled loopback app hosts, and a workspace gateway whose
 * credentials and app catalog (including enabled/disabled state) live in the platform store.
 * Routes are prefixed with /w/<workspaceId>. Org id == workspace id for every request.
 *
 * Every call to an app goes through `appFetch`: the framework's token is checked and signed
 * again with that app's own key (apps never hold the gateway's key), remote apps are reached
 * only when catalogued, with a Google ID token when `identityToken` is set, a deadline, a
 * per-app circuit breaker and a per-app rate limit. Bundled apps get a release in the
 * release log whenever their code digest changes.
 */
export async function startDemo(options: {
  apps: DemoApp[]; store: GatewayStore; workspaceId: string; signingKey: Uint8Array;
  issuer?: string; port?: number; host?: string;
  /**
   * Apps that run elsewhere (published to a cloud) are reached only when their endpoint is in
   * this workspace's catalog, and only over HTTPS unless this is `'any'` (local tests).
   */
  remoteApps?: 'https' | 'any';
  /** The release log; in memory when omitted. */
  releases?: ReleaseStore;
  /** `bundled` (local stack) or `hosted` (the gateway image on Cloud Run). */
  source?: Extract<ReleaseSource, 'bundled' | 'hosted'>;
  /** The gateway image digest, recorded on bundled releases. */
  image?: string;
  /** Caches the catalog with a revision probe (the Postgres platform store). */
  catalogSource?: CatalogSource;
  /** An identity token for calling a remote app (Cloud Run IAM), by audience; null for none. */
  identityToken?: (audience: string) => Promise<string | null>;
  /** Directory mode for the workspace MCP endpoint above this many callable apps (default 50). */
  mcpAppLimit?: number;
  /** Calls per app per minute through this gateway instance (default 600). */
  appRateLimit?: number;
}) {
  const issuer = options.issuer ?? 'embody-demo';
  const releases = options.releases ?? new MemoryReleaseStore();
  const cached = options.catalogSource ? new CachedGatewayStore(options.store, options.catalogSource) : options.store;
  const store = new McpDirectoryStore(cached, { limit: options.mcpAppLimit ?? 50, directory: ['admin'] });
  const hosts: { kernel: Kernel; host: ReturnType<typeof createHost>; storage: StorageConnection; endpoint: string; name: string }[] = [];
  let gateway: ReturnType<typeof createWorkspaceGateway> | undefined;
  let server: ReturnType<typeof createServer> | undefined;
  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    if (server) await new Promise<void>(resolve => { server!.close(() => resolve()); server!.closeAllConnections(); });
    await gateway?.close();
    for (const item of [...hosts].reverse()) {
      try { await item.host.stop(); } finally { await item.kernel.stop(); }
    }
  }
  // Run durable local events during requests, never on an idle CPU timer. The
  // demo has one organization; PostgreSQL RLS remains enabled for every operation.
  async function drain(item: typeof hosts[number]) {
    await item.storage.transaction(options.workspaceId, async tx => {
      const pending = await tx.outbox.list({ status: 'pending', limit: 100 });
      for (const event of pending) {
        if (Date.parse(event.scheduledAt) > Date.now()) continue;
        await item.kernel.handleEvent({ id: event.id, name: event.eventName,
          orgId: event.orgId,
          payload: event.payload, occurredAt: event.occurredAt }, tx);
        await tx.outbox.complete(event.id);
      }
    });
  }
  /** Boots one app host behind the gateway's fetch and returns its registration. */
  async function boot(spec: DemoApp): Promise<BundledRegistration> {
    if (stopped) throw new Error('The demo runtime is stopped');
    const storage = queueTransactions(spec.storage);
    const kernel = new Kernel({ plugins: spec.definition.plugins, storage });
    await kernel.boot();
    const presentation = compileHostPresentation(spec.definition, kernel.manifest);
    if (Object.keys(kernel.manifest.workflows ?? {}).length) {
      await kernel.stop();
      throw new Error('Demo launcher requires a request-bound workflow runner before enabling workflows');
    }
    const name = spec.definition.appId;
    // The host accepts only tokens signed with its own derived key, which only the gateway can make.
    const host = createHost({ kernel, appId: name, version: spec.definition.version,
      environment: 'production', presentation,
      verifier: gatewayJwtVerifier({ issuer, audience: name, key: appKeyBytes(options.signingKey, name),
        algorithms: ['HS256'], maxTokenAgeSeconds: 60 }) });
    const item = { kernel, host, storage, endpoint: '', name };
    hosts.push(item);
    await host.start();
    item.endpoint = await host.app.listen({ host: '127.0.0.1', port: spec.port ?? 0 });
    return { protocolVersion: 1, appId: name,
      version: spec.definition.version, endpoint: item.endpoint,
      healthCheckUrl: `${item.endpoint}/health`, manifest: presentation.manifest };
  }
  try {
    const booted: { registration: BundledRegistration; spec: DemoApp }[] = [];
    for (const spec of options.apps) booted.push({ registration: await boot(spec), spec });
    // Registration belongs to this deployment: refresh endpoints/manifests, never app state, and
    // record a release for every bundled app whose code changed.
    await syncCatalog({ store: options.store, releases }, options.workspaceId, booted.map(b => ({
      registration: b.registration, digest: b.spec.digest, source: options.source ?? 'bundled', image: options.image,
      ...(b.spec.source ? { sourceDigest: b.spec.source } : {}), ...(b.spec.note ? { note: b.spec.note } : {}) })));
    /**
     * The catalogued app at this origin in the calling workspace (only the control plane writes
     * the catalog). The workspace is the org of the gateway's own call token for this request.
     */
    const remoteApp = async (url: URL, workspaceId: string) => {
      if (url.protocol !== 'https:' && (options.remoteApps !== 'any' || url.protocol !== 'http:')) return null;
      const snapshot = await store.snapshot(workspaceId);
      return snapshot?.apps.find(app => app.state !== 'deleted' && new URL(app.registration.endpoint).origin === url.origin) ?? null;
    };
    const breakers = new Breakers();
    const limiter = new FixedWindowRateLimiter(options.appRateLimit ?? 600, 60_000);
    const appFetch: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const item = hosts.find(candidate => candidate.endpoint === url.origin);
      const headersIn = input instanceof Request ? input.headers : init?.headers;
      const app = item ? null : await remoteApp(url, await gatewayTokenOrg(headersIn, { issuer, gatewayKey: options.signingKey }) ?? options.workspaceId);
      if (!item && !app) throw new Error('Gateway target is not a bundled or catalogued application');
      const name = item?.name ?? app!.registration.appId;
      if (limiter.check(`app:${name}`) !== undefined) throw new Error('This app is receiving too many calls; try again in a minute');
      const headers = await resignHeaders(input instanceof Request ? input.headers : init?.headers,
        { issuer, gatewayKey: options.signingKey, appName: name });
      const signal = AbortSignal.any([AbortSignal.timeout(APP_CALL_TIMEOUT_MS), ...(init?.signal ? [init.signal] : [])]);
      if (!item) {
        const identity = await options.identityToken?.(url.origin);
        if (identity) headers.set('authorization', `Bearer ${identity}`);
        breakers.check(name);
        try {
          const response = await fetch(input instanceof Request ? input : url, { ...init, headers, signal });
          if (response.status >= 500) breakers.failure(name); else breakers.success(name);
          return response;
        } catch (error) { breakers.failure(name); throw error; }
      }
      const executing = url.pathname === '/execute' || url.pathname === '/execute/stream';
      if (executing) await drain(item);
      const response = await fetch(input instanceof Request ? input : url, { ...init, headers, signal });
      if (!executing) return response;
      // Buffer this demo's finite action stream so local outbox work finishes
      // before the gateway returns its terminal result to MCP/CLI clients.
      const body = await response.arrayBuffer();
      if (body.byteLength > 2_097_152) throw new Error('Demo action response is too large');
      await drain(item);
      return new Response(body, { status: response.status, headers: response.headers });
    };
    gateway = createWorkspaceGateway({ store,
      token: { issuer, key: options.signingKey, ttlSeconds: 60 },
      limiter: new FixedWindowRateLimiter(120, 60_000),
      audit: jsonLineAuditSink(line => process.stdout.write(line)), fetch: appFetch });
    // MCP POST responses still stream finite tool results. Reject standalone GET
    // event streams so an idle client cannot pin a billed Cloud Run instance.
    gateway.addHook('onRequest', async (request, reply) => {
      if (request.method === 'GET' && /^\/w\/[^/]+\/mcp(?:[/?]|$)/.test(request.url)) {
        reply.header('allow', 'POST, DELETE');
        return reply.code(405).send({ error: 'Use request-bound MCP POST transport' });
      }
    });
    registerCatalogRoutes(gateway, { store, releases });
    await gateway.ready();
    // Our own HTTP server, so each request carries its path into the store (MCP directory mode).
    const listening = createServer((request, response) =>
      requestScope.run({ path: request.url ?? '' }, () => gateway!.routing(request, response)));
    server = listening;
    await new Promise<void>((resolve, reject) => {
      listening.once('error', reject);
      listening.listen(options.port ?? 8080, options.host ?? '0.0.0.0', () => resolve());
    });
    const address = listening.address();
    const port = typeof address === 'object' && address ? address.port : options.port ?? 8080;
    const url = `http://${options.host === '0.0.0.0' || !options.host ? '127.0.0.1' : options.host}:${port}`;
    /**
     * Apps added while the gateway runs (published apps). The caller registers the returned
     * registration in the catalog; the gateway reaches the host as soon as this resolves.
     */
    const addApp = (app: DemoApp) => boot(app);
    /** Stops a host added with `addApp` (or a bundled one); the gateway can no longer reach it. */
    async function removeApp(endpoint: string) {
      const index = hosts.findIndex(item => item.endpoint === endpoint);
      if (index < 0) return false;
      const [item] = hosts.splice(index, 1);
      try { await item!.host.stop(); } finally { await item!.kernel.stop(); }
      return true;
    }
    return { url, workspaceUrl: `${url}/w/${options.workspaceId}`, stop, hosts, addApp, removeApp, releases, store, breakers };
  } catch (error) { await stop(); throw error; }
}
