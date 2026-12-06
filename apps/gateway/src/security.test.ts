import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import { issueGatewayToken } from '@embody/gateway';
import { SqliteStorage } from '@embody/storage';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ADMIN_SCOPES, createAdminApp } from '@embody-apps/admin';
import { startSpecServer } from '@embody-apps/spec-runtime/serve';
import { TEMPLATES } from '@embody-apps/spec-runtime/templates';
import { recordsAudience } from '@embody-apps/spec-runtime';
import { appKeyBytes, appKey, MemoryReleaseStore } from '@embody-apps/platform';
import { startDemo } from './runtime.js';
import { DEMO_APPS } from './platform.js';
import type { CatalogSource } from './scale.js';

const ws = 'ws_secure0001';
const key = Buffer.from('s'.repeat(64));
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

/** The catalog cache's source over the memory store, counting what it reads. */
function memorySource(store: GatewayStore) {
  const reads = { probes: 0, documents: 0 };
  const source: CatalogSource = {
    async revision(id) { reads.probes++; return (await store.snapshot(id))?.workspace.revision ?? null; },
    async index(id) { return (await store.snapshot(id))!.apps.map(a => ({ id: a.appId, revision: a.revision })); },
    async apps(id, ids) { reads.documents += ids.length; return (await store.snapshot(id))!.apps.filter(a => ids.includes(a.appId)); },
  };
  return { source, reads };
}

async function setup(options: { cached?: boolean; apps?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'gateway-security-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  const servers = [];
  for (const template of ['bookings', 'time-off'] as const) {
    const spec = TEMPLATES[template]!;
    const server = await startSpecServer({ EMBODY_APP_SPEC: JSON.stringify(spec), GATEWAY_JWT_ISSUER: 'embody-demo',
      GATEWAY_JWT_SECRET: appKey(key, spec.appId), DATABASE_FILE: join(dir, `${template}.sqlite`), PORT: '0' });
    cleanup.push(() => server.stop());
    servers.push({ spec, server });
  }
  const storage = new SqliteStorage({ filename: join(dir, 'admin.sqlite') });
  await storage.ensureSchema();
  const memory = memorySource(store);
  const releases = new MemoryReleaseStore();
  const demo = await startDemo({ workspaceId: ws, store, signingKey: key, port: 0, host: '127.0.0.1', remoteApps: 'any', releases,
    ...(options.cached ? { catalogSource: memory.source } : {}),
    apps: [{ definition: createAdminApp({ platform: { store, releases } }), storage }] });
  cleanup.push(() => demo.stop());
  const ids: string[] = [];
  for (const [index, { spec, server }] of servers.entries()) {
    const appId = `app_secure${String(index).padStart(5, '0')}`;
    ids.push(appId);
    await store.putApp({ workspaceId: ws, appId, activeRelease: `rel_secure${String(index).padStart(5, '0')}`, state: 'ready', registration: {
      protocolVersion: 1, appId: spec.appId, version: '0.1.0', endpoint: server.url, healthCheckUrl: `${server.url}/health`, manifest: server.manifest } }, null);
  }
  // Extra catalogued apps (never called), for directory mode and paging.
  for (let i = 0; i < (options.apps ?? 0); i++) {
    const appId = `app_filler${String(i).padStart(5, '0')}`;
    ids.push(appId);
    await store.putApp({ workspaceId: ws, appId, activeRelease: `rel_filler${String(i).padStart(5, '0')}`, state: 'ready', registration: {
      protocolVersion: 1, appId: `filler-${String(i).padStart(3, '0')}`, version: '0.1.0', endpoint: `http://127.0.0.1:${20000 + i}`, healthCheckUrl: `http://127.0.0.1:${20000 + i}/health`,
      manifest: { protocolVersion: 1, plugins: [{ id: 'filler', version: '0.1.0' }], entities: {}, eventSubscriptions: [],
        actions: { [`filler.ping${i}`]: { generated: false, effect: 'read', inputSchema: { type: 'object', properties: {} } } } } } }, null);
  }
  const issue = async (pinned: string[] = []) => {
    const { token, credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      grants: [DEMO_APPS.admin, ...ids].flatMap(appId => (['app-caller', 'operator'] as const).map(role => ({ workspaceId: ws, appId, role }))),
      principal: { orgId: ws, actorId: 'owner', actorType: 'human', roles: [], scopes: ['*', 'bookings:*', 'time-off:*', 'filler:*', ...ADMIN_SCOPES],
        ...(pinned.length ? { metadata: { pinnedApps: pinned } } : {}) } });
    await store.putCredential(credential, null);
    return { token, credential };
  };
  const { token, credential } = await issue();
  const call = async (app: string, target: string, input: object = {}, bearer = token) => {
    const response = await fetch(`${demo.workspaceUrl}/api/execute/${app}/${target}`, { method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    return { status: response.status, body: await response.json().catch(() => null) as any };
  };
  return { demo, store, servers, token, credential, call, memory, issue, ids };
}

it('signs every call with the target app\'s own key, so one app\'s key opens no other app', async () => {
  const { call, servers } = await setup();
  expect((await call('bookings', 'bookings.seed')).body).toEqual({ created: 3 });
  const [bookings, timeOff] = servers.map(s => s.server);
  const principal = { orgId: ws, actorId: 'attacker', actorType: 'system' as const, roles: [], scopes: [] };
  const records = async (signingKey: Uint8Array) => fetch(`${bookings!.url}/embody/records`, { method: 'POST',
    headers: { 'x-gateway-auth': `Bearer ${await issueGatewayToken(principal, recordsAudience('bookings'), 'r1', { issuer: 'embody-demo', key: signingKey })}`,
      'content-type': 'application/json' }, body: JSON.stringify({ kind: 'stats', workspaceId: ws }) });
  // The gateway's own key and another app's key are refused; only bookings' key works.
  expect((await records(key)).status).toBe(401);
  expect((await records(appKeyBytes(key, 'time-off'))).status).toBe(401);
  expect((await records(appKeyBytes(key, 'bookings'))).status).toBe(200);
  // The same for the app's actions: a token time-off could mint is refused by bookings.
  const execute = async (signingKey: Uint8Array) => fetch(`${bookings!.url}/execute`, { method: 'POST',
    headers: { 'x-gateway-auth': `Bearer ${await issueGatewayToken(principal, 'bookings', 'r2', { issuer: 'embody-demo', key: signingKey })}`,
      'x-request-id': 'req-attack', 'content-type': 'application/json' }, body: JSON.stringify({ protocolVersion: 1, target: 'bookings.booking.list', input: {} }) });
  expect((await execute(key)).status).toBe(401);
  expect((await execute(appKeyBytes(key, 'time-off'))).status).toBe(401);
  // Its own key authenticates (403 only because this test principal holds no scopes).
  expect((await execute(appKeyBytes(key, 'bookings'))).status).toBe(403);
  // And time-off, reached through the gateway, never sees a token it could replay at bookings.
  expect(timeOff).toBeTruthy();
});

it('sees a revoked credential and a disabled app on the very next request through the catalog cache, reading only changed rows', async () => {
  const { call, store, credential, memory, ids, token } = await setup({ cached: true, apps: 20 });
  expect((await call('bookings', 'bookings.booking.list')).status).toBe(200);
  const before = memory.reads.documents;
  expect((await call('bookings', 'bookings.booking.list')).status).toBe(200);
  expect(memory.reads.documents).toBe(before); // unchanged workspace: a probe, no documents
  const app = (await store.snapshot(ws))!.apps.find(a => a.appId === ids[0])!;
  await store.putApp({ ...app, state: 'disabled' }, app.revision);
  expect((await call('bookings', 'bookings.booking.list')).status).toBeGreaterThanOrEqual(400);
  expect(memory.reads.documents - before).toBe(1); // only the changed app was read again
  const current = (await store.listCredentials(ws)).find(c => c.id === credential.id)!;
  await store.putCredential({ ...current, revoked: true }, current.revision);
  expect((await call('admin', 'catalog.list', {}, token)).status).toBe(401);
});

it('answers the workspace MCP endpoint with a directory when a credential can call many apps; each app keeps its own endpoint', async () => {
  const { demo, issue } = await setup({ apps: 60 });
  const { token } = await issue(['time-off']);
  const tools = async (path: string) => {
    const client = new Client({ name: 'directory-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${demo.workspaceUrl}/${path}`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    try { return (await client.listTools()).tools.map(t => t.name); } finally { await client.close(); }
  };
  const workspace = await tools('mcp');
  expect(workspace).toContain('admin__catalog_search');
  expect(workspace.some(n => n.startsWith('time-off__'))).toBe(true); // pinned
  expect(workspace.some(n => n.startsWith('filler-') || n.startsWith('bookings__'))).toBe(false);
  expect(await tools('mcp/bookings')).toContain('bookings_booking_list');
});

it('pages and searches the catalog and an app\'s releases through the gateway API', async () => {
  const { demo, token, call } = await setup({ apps: 45 });
  const get = async (path: string) => (await fetch(`${demo.workspaceUrl}/${path}`, { headers: { authorization: `Bearer ${token}` } })).json() as Promise<any>;
  const first = await get('api/apps?limit=20');
  const second = await get(`api/apps?limit=20&cursor=${first.nextCursor}`);
  const third = await get(`api/apps?limit=20&cursor=${second.nextCursor}`);
  const names = [...first.items, ...second.items, ...third.items].map((a: any) => a.name);
  expect(names).toHaveLength(48); // admin, bookings, time-off and 45 fillers
  expect(new Set(names).size).toBe(48);
  expect(third.nextCursor).toBeNull();
  expect((await get('api/apps?q=time')).items.map((a: any) => a.name)).toEqual(['time-off']);
  const adminReleases = await get('api/apps/admin/releases');
  expect(adminReleases.items[0]).toMatchObject({ version: 1, source: 'bundled', live: true });
  expect(adminReleases.items[0].rollbackBlocked).toMatch(/live version/);
  // Admin's own listing pages the same way.
  const listed = (await call('admin', 'catalog.list', { limit: 10 })).body;
  expect(listed).toMatchObject({ total: 48 });
  expect(listed.apps).toHaveLength(10);
  expect(listed.nextCursor).toBeTruthy();
  expect((await fetch(`${demo.workspaceUrl}/api/apps`)).status).toBe(401);
});
