import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import { SqliteStorage } from '@embody/storage';
import { createAdminApp } from '@embody-apps/admin';
import { startSpecServer } from '@embody-apps/spec-runtime/serve';
import { TEMPLATES } from '@embody-apps/spec-runtime/templates';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { appKey } from '@embody-apps/platform';
import { startDemo } from './runtime.js';

// A published cloud app runs outside the gateway's process: here, a spec runtime server on loopback.
const ws = 'ws_remote0001';
const key = Buffer.alloc(32, 5);
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

async function setup(remoteApps?: 'https' | 'any', register = true, template: keyof typeof TEMPLATES = 'bookings') {
  const spec = TEMPLATES[template]!;
  const dir = await mkdtemp(join(tmpdir(), 'gateway-remote-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const store: GatewayStore = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  const server = await startSpecServer({ EMBODY_APP_SPEC: JSON.stringify(spec), GATEWAY_JWT_ISSUER: 'embody-demo',
    GATEWAY_JWT_SECRET: appKey(key, spec.appId), DATABASE_FILE: join(dir, 'bookings.sqlite'), PORT: '0' });
  cleanup.push(() => server.stop());
  const storage = new SqliteStorage({ filename: join(dir, 'admin.sqlite') });
  await storage.ensureSchema();
  const demo = await startDemo({ workspaceId: ws, store, signingKey: key, port: 0, host: '127.0.0.1', ...(remoteApps ? { remoteApps } : {}),
    apps: [{ definition: createAdminApp({ platform: { store } }), storage }] });
  cleanup.push(() => demo.stop());
  const appId = 'app_remote00001';
  if (register) await store.putApp({ workspaceId: ws, appId, activeRelease: 'rel_remote00001', state: 'ready', registration: {
    protocolVersion: 1, appId: spec.appId, version: '0.1.0', endpoint: server.url, healthCheckUrl: `${server.url}/health`, manifest: server.manifest } }, null);
  const { token, credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: [{ workspaceId: ws, appId, role: 'app-caller' }],
    principal: { orgId: ws, actorId: 'owner', actorType: 'human', roles: [], scopes: [`${spec.appId}:*`] } });
  await store.putCredential(credential, null);
  const call = async (target: string, input: object = {}) => {
    const response = await fetch(`${demo.workspaceUrl}/api/execute/${spec.appId}/${target}`, { method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    return { status: response.status, body: await response.json() as any };
  };
  return { call, store, appId, token, url: demo.workspaceUrl, manifest: server.manifest };
}

it('reaches an app that runs elsewhere when its endpoint is in the catalog', async () => {
  const { call, store, appId } = await setup('any');
  expect((await call('bookings.seed')).body).toEqual({ created: 3 });
  const rows = (await call('bookings.booking.list')).body.rows as Record<string, string>[];
  expect(rows).toHaveLength(3);
  expect((await call('bookings.confirm', { id: rows.find(r => r['status'] === 'scheduled')!['id'] })).body).toMatchObject({ status: 'confirmed' });
  // Once the catalog entry is deleted, the gateway no longer goes there.
  const app = (await store.snapshot(ws))!.apps.find(a => a.appId === appId)!;
  await store.putApp({ ...app, state: 'deleted' }, app.revision);
  expect((await call('bookings.booking.list')).status).toBeGreaterThanOrEqual(400);
});

it('reaches apps outside the process only over HTTPS by default', async () => {
  const { call } = await setup();
  expect((await call('bookings.booking.list')).status).toBeGreaterThanOrEqual(500);
});

it('queues overlapping SQLite transactions instead of failing them', async () => {
  const { queueTransactions } = await import('./runtime.js');
  const dir = await mkdtemp(join(tmpdir(), 'gateway-queue-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const raw = new SqliteStorage({ filename: join(dir, 'q.sqlite') });
  await raw.ensureSchema();
  cleanup.push(() => raw.close());
  const order: string[] = [];
  const slow = (storage: typeof raw) => storage.transaction(ws, async tx => {
    await tx.outbox.list({ status: 'pending', limit: 1 });
    await new Promise(resolve => setTimeout(resolve, 200));
    order.push('slow');
  });
  const fast = (storage: typeof raw) => storage.transaction(ws, async () => { order.push('fast'); });
  // Unqueued, the second transaction is refused (what failed requests during a slow publish step).
  const unqueued = await Promise.allSettled([slow(raw), new Promise(r => setTimeout(r, 20)).then(() => fast(raw))]);
  expect(unqueued[1].status).toBe('rejected');
  order.length = 0;
  const queued = queueTransactions(raw);
  const results = await Promise.allSettled([slow(queued as typeof raw), new Promise(r => setTimeout(r, 20)).then(() => fast(queued as typeof raw))]);
  expect(results.map(r => r.status)).toEqual(['fulfilled', 'fulfilled']);
  expect(order).toEqual(['slow', 'fast']);
});

it('gives a hyphenated app\'s view the tool names the gateway\'s MCP endpoint really uses', async () => {
  const { token, url, manifest } = await setup('any', true, 'time-off');
  const client = new Client({ name: 'remote-test', version: '1.0.0' }, { capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } as never });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  try {
    const names = (await client.listTools()).tools.map(t => t.name);
    expect(names).toContain('time-off__time_off_approve');
    const view = Object.values(manifest.views ?? {})[0]!;
    const resource = await client.readResource({ uri: view.resourceUri });
    const html = (resource.contents[0] as { text: string }).text;
    const config = JSON.parse(/<script type="application\/json" id="spec-app">([^<]*)<\/script>/.exec(html)![1]!) as { tools: Record<string, string> };
    expect(Object.values(config.tools).length).toBeGreaterThan(1);
    for (const name of Object.values(config.tools)) expect(names).toContain(name);
  } finally { await client.close(); }
});
