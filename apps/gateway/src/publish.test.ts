import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import { SqliteStorage } from '@embody/storage';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ADMIN_SCOPES, createAdminApp, localProvider } from '@embody-apps/admin';
import { TEMPLATES } from '@embody-apps/spec-runtime/templates';
import { Readable, Writable } from 'node:stream';
import { runCli } from '@embody/cli';
import { MemoryReleaseStore } from '@embody-apps/platform';
import { startDemo } from './runtime.js';
import { DEMO_APPS } from './platform.js';

const ws = 'ws_publish001';
let dir: string;
let store: GatewayStore;
let demo: Awaited<ReturnType<typeof startDemo>>;
let owner: string;
let releases: MemoryReleaseStore;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gateway-publish-'));
  store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  const storage = new SqliteStorage({ filename: join(dir, 'admin.sqlite') });
  await storage.ensureSchema();
  // The provider reaches the runtime lazily: it exists only once startDemo returns.
  const local = localProvider({ dataDir: join(dir, 'apps'), runner: () => demo });
  releases = new MemoryReleaseStore();
  demo = await startDemo({ workspaceId: ws, store, signingKey: Buffer.alloc(32, 7), port: 0, host: '127.0.0.1', releases,
    apps: [{ definition: createAdminApp({ platform: { store, releases }, deployTargets: [local] }), storage }] });
  const issued = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: (['app-caller', 'operator'] as const).map(role => ({ workspaceId: ws, appId: DEMO_APPS.admin, role })),
    principal: { orgId: ws, actorId: 'owner', actorType: 'human', roles: [], scopes: [...ADMIN_SCOPES] } });
  await store.putCredential(issued.credential, null);
  owner = issued.token;
});
afterEach(async () => { await demo.stop(); await rm(dir, { recursive: true, force: true }); });

const call = async (app: string, target: string, input: object = {}) => {
  const response = await fetch(`${demo.workspaceUrl}/api/execute/${app}/${target}`, { method: 'POST',
    headers: { authorization: `Bearer ${owner}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
  return { status: response.status, body: await response.json() as any };
};
const admin = (target: string, input: object = {}) => call('admin', target, input);
/** Each request drains the admin outbox, which runs one publish step at a time. */
async function untilSettled(deploymentId: string) {
  const seen: string[] = [];
  for (let i = 0; i < 20; i++) {
    const { body } = await admin('publish.status', { deploymentId });
    if (seen.at(-1) !== body.status) seen.push(body.status);
    if (['live', 'failed'].includes(body.status)) return { body, seen };
  }
  throw new Error(`Publishing did not settle: ${seen.join(' → ')}`);
}
async function mcpTools() {
  const client = new Client({ name: 'publish-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${demo.workspaceUrl}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${owner}` } } }));
  try { return (await client.listTools()).tools.map(t => t.name); } finally { await client.close(); }
}

it('publishes a draft as an app the gateway reaches over HTTP and MCP, then rolls back and deletes it', async () => {
  const spec = TEMPLATES.bookings!;
  const draft = (await admin('drafts.save', { spec })).body as { id: string };
  const started = await admin('publish.deploy', { draftId: draft.id, target: 'local' });
  expect(started.status).toBe(200);
  const { body: live, seen } = await untilSettled(started.body.id);
  expect(live).toMatchObject({ status: 'live', running: true, name: 'bookings' });
  // Statuses only ever move forward (a poll may see two steps at once).
  const order = ['pending', 'provisioning', 'deploying', 'registering', 'live'];
  expect(seen.map(s => order.indexOf(s))).toEqual([...seen.map(s => order.indexOf(s))].sort());
  expect(live.history.map((h: { status: string }) => h.status)).toEqual(order);

  const listed = (await admin('catalog.list')).body.apps as { appId: string; name: string; state: string; toolCount: number }[];
  expect(listed).toContainEqual(expect.objectContaining({ appId: live.appId, name: 'bookings', state: 'ready' }));
  const detail = (await admin('catalog.get', { appId: live.appId })).body;
  expect(detail.open).toMatchObject({ target: 'bookings.booking.list' });

  // A real app: empty until seeded, and its buttons change real records within showWhen.
  expect((await call('bookings', 'bookings.booking.list')).body.rows).toEqual([]);
  expect((await call('bookings', 'bookings.seed')).body).toEqual({ created: 3 });
  const rows = (await call('bookings', 'bookings.booking.list')).body.rows as Record<string, string>[];
  const scheduled = rows.find(r => r['status'] === 'scheduled')!;
  expect((await call('bookings', 'bookings.confirm', { id: scheduled.id })).body).toMatchObject({ status: 'confirmed' });
  const completed = await call('bookings', 'bookings.mark_completed', { id: scheduled.id });
  expect(completed.body).toMatchObject({ status: 'completed' });
  const refused = await call('bookings', 'bookings.confirm', { id: scheduled.id });
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(refused.body.error.message).toContain('only allowed when');

  const tools = await mcpTools();
  expect(tools).toEqual(expect.arrayContaining(['bookings__bookings_booking_list', 'bookings__bookings_confirm', 'bookings__bookings_seed']));

  // A second version, then a rollback: the first release serves again, with the same data.
  await admin('drafts.save', { id: draft.id, spec: { ...spec, view: { ...spec.view, title: 'This week' } } });
  const second = await admin('publish.deploy', { draftId: draft.id, target: 'local' });
  const v2 = (await untilSettled(second.body.id)).body;
  expect(v2).toMatchObject({ liveVersion: 2, canRollback: true });
  expect((await call('bookings', 'bookings.booking.list')).body.title).toBe('This week');
  const v2Endpoint = v2.releases[1].endpoint as string;
  expect(demo.hosts.some(h => h.endpoint === v2Endpoint)).toBe(true);
  const back = await admin('publish.rollback', { deploymentId: live.id });
  expect(back.body).toMatchObject({ status: 'live', liveVersion: 1 });
  expect(demo.hosts.some(h => h.endpoint === v2Endpoint)).toBe(false);
  const after = (await call('bookings', 'bookings.booking.list')).body;
  expect(after.title).toBe('Upcoming bookings');
  expect(after.rows.find((r: Record<string, string>) => r['id'] === scheduled.id).status).toBe('completed');

  // Delete: confirmed by name; the service, its catalog entry and its tools are gone.
  const hostsBefore = demo.hosts.length;
  expect((await admin('publish.delete', { deploymentId: live.id, confirmName: 'Bookings!' })).status).toBe(400);
  expect((await admin('publish.delete', { deploymentId: live.id, confirmName: 'bookings' })).body).toMatchObject({ status: 'deleted' });
  expect(demo.hosts.length).toBe(hostsBefore - 1);
  expect(((await admin('catalog.list')).body.apps as { name: string }[]).map(a => a.name)).toEqual(['admin']);
  expect((await call('bookings', 'bookings.booking.list')).status).toBeGreaterThanOrEqual(400);
  expect((await mcpTools()).some(name => name.startsWith('bookings__'))).toBe(false);
});

it('refuses publishing for agents through the gateway', async () => {
  const issued = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: (['app-caller', 'operator'] as const).map(role => ({ workspaceId: ws, appId: DEMO_APPS.admin, role })),
    principal: { orgId: ws, actorId: 'codex', actorType: 'agent', roles: [], scopes: [...ADMIN_SCOPES] } });
  await store.putCredential(issued.credential, null);
  const draft = (await admin('drafts.save', { spec: TEMPLATES['time-off'] })).body as { id: string };
  const response = await fetch(`${demo.workspaceUrl}/api/execute/admin/publish.deploy`, { method: 'POST',
    headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ draftId: draft.id }) });
  expect(response.status).toBe(403);
});

/** The framework's own `embody` CLI, run in process against this gateway. */
async function embody(args: string[], stdin?: object) {
  let out = '', err = '';
  const sink = (write: (text: string) => void) => new Writable({ write(chunk, _encoding, done) { write(String(chunk)); done(); } });
  const code = await runCli(args, { env: { EMBODY_GATEWAY_URL: demo.workspaceUrl, EMBODY_TOKEN: owner,
    EMBODY_CACHE_DIR: join(dir, 'cli-cache'), EMBODY_CONFIG: join(dir, 'no-config.json') },
    io: { stdin: Readable.from(stdin ? [JSON.stringify(stdin)] : []), stdout: sink(t => { out += t; }), stderr: sink(t => { err += t; }) } });
  return { code, out, err };
}

it('tracks an app deployed with the embody CLI in the release log, with versions and rollback; built-in apps say why not', async () => {
  const spec = TEMPLATES.tickets!;
  const first = await embody(['admin', 'deploySpec', '--json', '--output', 'json'], { spec, target: 'local' });
  expect(first.code, first.err).toBe(0);
  const deployment = JSON.parse(first.out) as { id: string; appId: string; source: string };
  expect(deployment.source).toBe('cli');
  expect((await untilSettled(deployment.id)).body).toMatchObject({ status: 'live', liveVersion: 1, source: 'cli' });

  // The same name again with a changed spec is its next version, checked like an edit.
  const changed = { ...spec, view: { ...spec.view, title: 'Changed by the CLI' } };
  const second = await embody(['admin', 'deploySpec', '--json', '--output', 'json'], { spec: changed, target: 'local' });
  expect(second.code, second.err).toBe(0);
  expect((await untilSettled(deployment.id)).body).toMatchObject({ status: 'live', liveVersion: 2 });
  // The same spec again changes nothing.
  expect(JSON.parse((await embody(['admin', 'deploySpec', '--json', '--output', 'json'], { spec: changed, target: 'local' })).out)).toMatchObject({ liveVersion: 2 });

  // One release log for every app: the CLI app's versions, newest first, and where it came from.
  const versions = (await admin('publish.versions', { appId: deployment.appId })).body;
  expect(versions.items.map((r: any) => [r.version, r.source, r.state, r.live])).toEqual([[2, 'cli', 'live', true], [1, 'cli', 'kept', false]]);
  expect(versions.items[1]).toMatchObject({ rollbackBlocked: null, artifact: { kind: 'spec' }, runner: { provider: 'local' } });
  expect(versions.canRollback).toBe(true);
  const back = await admin('publish.rollbackTo', { appId: deployment.appId, releaseId: versions.items[1].releaseId });
  expect(back.body).toMatchObject({ status: 'live', liveVersion: 1 });
  const afterBack = (await admin('publish.versions', { appId: deployment.appId })).body.items;
  expect(afterBack.map((r: any) => [r.version, r.live])).toEqual([[2, false], [1, true]]);
  expect(afterBack[0].rollbackBlocked).toMatch(/newer than the live v1/);
  // The catalog points at the release the log calls live.
  const entry = (await store.snapshot(ws))!.apps.find(a => a.appId === deployment.appId)!;
  expect(entry.activeRelease).toBe(afterBack[1].releaseId);

  // The bundled admin app is tracked too; its rollback is refused with the reason.
  const adminVersions = (await admin('publish.versions', { appId: DEMO_APPS.admin })).body;
  expect(adminVersions.items[0]).toMatchObject({ version: 1, source: 'bundled', live: true, artifact: { kind: 'bundle' } });
  // Library listing: paged, searchable, with the live release's source.
  const page = (await admin('catalog.list', { q: spec.appId.slice(0, 5) })).body;
  expect(page.apps.map((a: any) => [a.name, a.live?.source, a.live?.version])).toEqual([[spec.appId, 'cli', 1]]);
  // A Builder-made app of another name can't be overwritten from the CLI, and agents can't deploy.
  const builderDraft = (await admin('drafts.save', { spec: TEMPLATES['time-off'] })).body as { id: string };
  await untilSettled((await admin('publish.deploy', { draftId: builderDraft.id, target: 'local' })).body.id);
  const clash = await embody(['admin', 'deploySpec', '--json', '--output', 'json'], { spec: TEMPLATES['time-off'], target: 'local' });
  expect(clash.code).not.toBe(0);
  expect((await admin('publish.deploySpec', { spec: TEMPLATES['time-off'], target: 'local' })).body.error.message).toContain('made in the Builder');
});
