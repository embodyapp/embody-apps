import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import { SqliteStorage } from '@embody/storage';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ADMIN_SCOPES, createAdminApp } from '@embody-apps/admin';
import { startDemo } from './runtime.js';
import { DEMO_APPS } from './platform.js';

const ws = 'ws_admin0001';
let dir: string;
let store: GatewayStore;
let demo: Awaited<ReturnType<typeof startDemo>>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'admin-gateway-'));
  store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  const storage = new SqliteStorage({ filename: join(dir, 'admin.sqlite') });
  await storage.ensureSchema();
  demo = await startDemo({ workspaceId: ws, store, signingKey: Buffer.alloc(32, 9), port: 0, host: '127.0.0.1',
    apps: [{ definition: createAdminApp({ platform: { store } }), storage }] });
});
afterEach(async () => { await demo.stop(); await rm(dir, { recursive: true, force: true }); });

async function issue(actorId: string, actorType: 'human' | 'agent', roles: ('app-caller' | 'operator')[]) {
  const { token, credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: roles.map(role => ({ workspaceId: ws, appId: DEMO_APPS.admin, role })),
    principal: { orgId: ws, actorId, actorType, roles: [], scopes: [...ADMIN_SCOPES] } });
  await store.putCredential(credential, null);
  return token;
}
const call = async (token: string, target: string, input: object = {}) => {
  const response = await fetch(`${demo.workspaceUrl}/api/execute/admin/${target}`, { method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
  return { status: response.status, body: await response.json() as any };
};

it('runs the admin app behind the workspace gateway with the caller\'s own credential', async () => {
  const owner = await issue('owner', 'human', ['app-caller', 'operator']);
  const agent = await issue('agent', 'agent', ['app-caller', 'operator']);
  const operatorOnly = await issue('console', 'human', ['operator']);

  const listed = await call(owner, 'catalog.list');
  expect(listed.status).toBe(200);
  expect(listed.body.apps.map((a: any) => [a.name, a.canManage])).toEqual([['admin', true]]);
  expect((await call(owner, 'workspace.whoami')).body).toMatchObject({ name: 'owner', workspaceId: ws });

  // The gateway forwards only the verified credential id; issuing is for people, not agents.
  expect((await call(agent, 'access.issue', { appId: DEMO_APPS.admin, name: 'x', actorType: 'agent', role: 'app-caller', expiresInDays: 1 })).status).toBe(403);
  const issued = await call(owner, 'access.issue', { appId: DEMO_APPS.admin, name: 'helper', actorType: 'agent', role: 'app-caller', expiresInDays: 1 });
  expect(issued.status).toBe(200);
  expect((await call(issued.body.token, 'catalog.list')).status).toBe(200);
  // Operating without the caller role means the admin app's tools are not reachable at all.
  expect((await call(operatorOnly, 'catalog.list')).status).toBeGreaterThanOrEqual(400);
  expect((await call('not-a-token', 'catalog.list')).status).toBe(401);

  // The same actions are MCP tools, with the Builder preview view attached.
  const client = new Client({ name: 'admin-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${demo.workspaceUrl}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${owner}` } } }));
  try {
    const names = (await client.listTools()).tools.map(t => t.name);
    expect(names).toEqual(expect.arrayContaining(['admin__catalog_list', 'admin__lifecycle_disable', 'admin__preview_show', 'admin__assistant_reply']));
  } finally { await client.close(); }
});
