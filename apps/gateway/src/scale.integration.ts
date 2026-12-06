import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { Pool } from 'pg';
import { newCredential } from '@embody/gateway';
import { stableStringify } from '@embody/core';
import { SqliteStorage } from '@embody/storage';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ADMIN_SCOPES, createAdminApp } from '@embody-apps/admin';
import { startSpecServer } from '@embody-apps/spec-runtime/serve';
import { TEMPLATES } from '@embody-apps/spec-runtime/templates';
import { appendRelease, appKey, PostgresReleaseStore } from '@embody-apps/platform';
import { startDemo } from './runtime.js';
import { DEMO_APPS, openPlatformStore, platformConfig, PLATFORM_SCHEMA, provisionPlatform } from './platform.js';
import { CachedGatewayStore, postgresCatalogSource } from './scale.js';

/**
 * Synthetic scale run: thousands of catalogued apps in a real Postgres platform store, then the
 * paths that must stay fast. Needs a disposable loopback database (SCALE_DATABASE_URL); the
 * platform schema in it is dropped first. `pnpm --filter @embody-apps/gateway test:scale`.
 */
const adminUrl = process.env.SCALE_DATABASE_URL;
const APPS = Number(process.env.SCALE_APPS ?? 5000);
const ws = 'ws_scale0001';
const key = Buffer.from('z'.repeat(64));

async function timed(runs: number, fn: () => Promise<unknown>) {
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  const at = (q: number) => Number(samples[Math.min(samples.length - 1, Math.floor(q * samples.length))]!.toFixed(1));
  return { p50: at(0.5), p95: at(0.95), runs };
}

it.skipIf(!adminUrl)(`stays fast with ${APPS} apps: catalog listing, routing, MCP tool listing, versions`, async () => {
  const url = new URL(adminUrl!);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('The scale test needs a disposable loopback PostgreSQL database');
  const admin = { connectionString: adminUrl, ssl: false as const };
  const reset = new Pool(admin);
  try {
    await reset.query(`DROP SCHEMA IF EXISTS ${PLATFORM_SCHEMA} CASCADE`);
    await reset.query(`DROP ROLE IF EXISTS ${PLATFORM_SCHEMA}_runtime`);
  } finally { await reset.end(); }
  await provisionPlatform(admin, 'scale-disposable');
  const runtimeUrl = new URL(adminUrl!);
  runtimeUrl.username = `${PLATFORM_SCHEMA}_runtime`;
  runtimeUrl.password = 'scale-disposable';
  const store = await openPlatformStore(runtimeUrl.toString());
  const config = platformConfig(runtimeUrl.toString());
  const releases = new PostgresReleaseStore(config);
  const probe = new Pool({ ...config, max: 2 });
  await store.createWorkspace(ws);

  const dir = await mkdtemp(join(tmpdir(), 'gateway-scale-'));
  const bookings = TEMPLATES.bookings!;
  const server = await startSpecServer({ EMBODY_APP_SPEC: JSON.stringify(bookings), GATEWAY_JWT_ISSUER: 'embody-demo',
    GATEWAY_JWT_SECRET: appKey(key, 'bookings'), DATABASE_FILE: join(dir, 'bookings.sqlite'), PORT: '0' });
  const results: Record<string, unknown> = { apps: APPS };
  try {
    // Seed: one real app (bookings) and APPS - 1 copies of its manifest under other names.
    const template = JSON.stringify(server.manifest);
    results['manifestBytes'] = Buffer.byteLength(template);
    const seedStart = performance.now();
    const ids: string[] = [];
    for (let i = 0; i < APPS; i++) {
      const name = i === 0 ? 'bookings' : `s${String(i).padStart(5, '0')}`;
      const appId = `app_scale${String(i).padStart(6, '0')}`;
      ids.push(appId);
      const manifest = i === 0 ? server.manifest : JSON.parse(template.replaceAll('bookings', name));
      const endpoint = i === 0 ? server.url : `https://${name}.example.com`;
      await store.putApp({ workspaceId: ws, appId, activeRelease: `rel_scale${String(i).padStart(6, '0')}`, state: 'ready',
        registration: { protocolVersion: 1, appId: name, version: '0.1.0', endpoint, healthCheckUrl: `${endpoint}/health`, manifest } }, null);
    }
    results['seedSeconds'] = Number(((performance.now() - seedStart) / 1000).toFixed(1));
    // 200 versions of bookings in the release log.
    for (let v = 1; v <= 200; v++) await appendRelease(releases, ws, ids[0]!, { name: 'bookings', title: 'Bookings', source: 'cli',
      artifact: { kind: 'spec', digest: `sha256:${String(v).padStart(64, '0')}` }, manifestHash: null, runner: { provider: 'local', service: `s${v}` },
      migrations: { remap: [], clear: [], deleted: [] }, changes: [`Version ${v}`], baseReleaseId: null, createdBy: 'scale', createdAt: new Date().toISOString(),
      ref: {}, registration: null, state: v === 200 ? 'live' : 'kept' }, new Date().toISOString());

    // People: an owner who can call and operate every app; an agent granted 10 apps.
    const grantsFor = (apps: string[], roles: ('app-caller' | 'operator')[]) => apps.flatMap(appId => roles.map(role => ({ workspaceId: ws, appId, role })));
    const owner = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      grants: grantsFor([DEMO_APPS.admin, ...ids], ['app-caller', 'operator']),
      principal: { orgId: ws, actorId: 'owner', actorType: 'human', roles: [], scopes: ['*', 'bookings:*', ...ADMIN_SCOPES] } });
    const agent = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      grants: grantsFor(ids.slice(0, 10), ['app-caller']),
      principal: { orgId: ws, actorId: 'agent', actorType: 'agent', roles: [], scopes: ['bookings:*'] } });
    await store.putCredential(owner.credential, null);
    await store.putCredential(agent.credential, null);

    // The framework store's own snapshot (what every request read before the cache).
    // At thousands of apps this exceeds the framework store's own 5 s query timeout.
    try { results['snapshotUncachedMs'] = await timed(3, () => store.snapshot(ws)); }
    catch (error) { results['snapshotUncachedMs'] = `failed: ${(error as Error).message}`; }
    const cache = new CachedGatewayStore(store, postgresCatalogSource(probe));
    results['snapshotColdLoadMs'] = await timed(1, () => cache.snapshot(ws));
    results['snapshotCachedMs'] = await timed(200, () => cache.snapshot(ws));
    const first = (await store.snapshot(ws))!.apps[1]!;
    results['snapshotAfterOneChangeMs'] = await timed(1, async () => {
      await store.putApp({ ...first, state: 'disabled' }, first.revision);
      await cache.snapshot(ws);
    });
    results['rowsReadForOneChange'] = cache.stats.rowsRead - APPS;

    const storage = new SqliteStorage({ filename: join(dir, 'admin.sqlite') });
    await storage.ensureSchema();
    // Admin and the gateway share the cached store.
    const demo = await startDemo({ workspaceId: ws, store: cache, signingKey: key, port: 0, host: '127.0.0.1', remoteApps: 'any', releases,
      source: 'hosted', apps: [{ definition: createAdminApp({ platform: { store: cache, releases } }), storage }] });
    try {
      const get = (path: string, token = owner.token) => fetch(`${demo.workspaceUrl}/${path}`, { headers: { authorization: `Bearer ${token}` } })
        .then(async r => { expect(r.status, path).toBe(200); return r.json() as Promise<any>; });
      const call = (app: string, target: string, input: object, token = owner.token) => fetch(`${demo.workspaceUrl}/api/execute/${app}/${target}`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(input) })
        .then(async r => { expect(r.status, target).toBe(200); return r.json() as Promise<any>; });

      // Catalog listing, paged and searched (gateway API and Admin's catalog.list).
      const page = await get('api/apps?limit=50');
      expect(page.items).toHaveLength(50);
      results['catalogPageMs'] = await timed(30, () => get('api/apps?limit=50'));
      results['catalogSearchMs'] = await timed(30, () => get('api/apps?q=s0420&limit=50'));
      results['adminCatalogListMs'] = await timed(20, () => call('admin', 'catalog.list', { limit: 50 }));
      results['adminCatalogListAgentMs'] = await timed(20, async () => {
        const response = await fetch(`${demo.workspaceUrl}/api/apps?limit=50`, { headers: { authorization: `Bearer ${agent.token}` } });
        expect((await response.json() as any).items).toHaveLength(10);
      });
      // Routing: one call to one of thousands of apps, through the whole gateway.
      await call('bookings', 'bookings.seed', {});
      results['routeOwnerMs'] = await timed(30, () => call('bookings', 'bookings.booking.list', {}));
      results['routeAgentMs'] = await timed(30, () => call('bookings', 'bookings.booking.list', {}, agent.token));
      // Versions: 200 releases, paged.
      results['versionsPageMs'] = await timed(20, () => get(`api/apps/${ids[0]}/releases?limit=20`));
      // MCP tools/list.
      const tools = async (path: string, token: string) => {
        const client = new Client({ name: 'scale', version: '1.0.0' });
        await client.connect(new StreamableHTTPClientTransport(new URL(`${demo.workspaceUrl}/${path}`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
        try { return (await client.listTools()).tools.length; } finally { await client.close(); }
      };
      results['mcpWorkspaceOwnerTools'] = await tools('mcp', owner.token);
      results['mcpWorkspaceOwnerMs'] = await timed(10, () => tools('mcp', owner.token));
      results['mcpOneAppTools'] = await tools('mcp/s00042', owner.token);
      results['mcpOneAppMs'] = await timed(10, () => tools('mcp/s00042', owner.token));
      results['mcpAgentTools'] = await tools('mcp', agent.token);
      results['mcpAgentMs'] = await timed(10, () => tools('mcp', agent.token));
      expect(results['mcpWorkspaceOwnerTools']).toBeLessThan(100);
    } finally { await demo.stop(); await storage.close(); }
  } finally {
    console.log(`SCALE RESULTS ${stableStringify(results)}`);
    if (process.env.SCALE_RESULTS) await writeFile(process.env.SCALE_RESULTS, JSON.stringify(results, null, 2));
    await server.stop(); await rm(dir, { recursive: true, force: true });
    await releases.close(); await probe.end(); await store.close();
  }
}, 900_000);
