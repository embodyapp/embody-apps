import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@embody/testing';
import { MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import type { Principal } from '@embody/core';
import { ADMIN_SCOPES, adminPlugins } from '../plugins.js';

const ws = 'ws_test0001';
let port = 18100;
const registration = (appId: string) => (port++, {
  protocolVersion: 1 as const, appId, version: '1.0.0', endpoint: `http://127.0.0.1:${port}`, healthCheckUrl: `http://127.0.0.1:${port}/health`,
  manifest: { protocolVersion: 1 as const, plugins: [{ id: appId, version: '1.0.0' }], entities: {}, eventSubscriptions: [],
    actions: { [`${appId}.ping`]: { generated: false, effect: 'read' as const, inputSchema: { type: 'object', properties: {} } } } },
});
let store: GatewayStore;
let h: TestHarness;
const ids = { kanban: 'app_kanban0001', admin: 'app_admin0001' };
async function issue(actorId: string, grants: [keyof typeof ids, 'app-caller' | 'operator'][], actorType: Principal['actorType'] = 'human') {
  const { credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: grants.map(([app, role]) => ({ workspaceId: ws, appId: ids[app], role })),
    principal: { orgId: ws, actorId, actorType, roles: [], scopes: [...ADMIN_SCOPES] } });
  return store.putCredential(credential, null);
}
// What the gateway does: the caller's own principal plus the verified credential id.
const as = (credential: { id: string; principal: Principal }, extra: Partial<Principal> = {}) =>
  h.as({ ...credential.principal, ...extra, metadata: { credentialId: credential.id } });

beforeEach(async () => {
  store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  for (const [name, appId] of Object.entries(ids))
    await store.putApp({ workspaceId: ws, appId, registration: registration(name), activeRelease: 'rel_demo000001', state: 'ready' }, null);
  h = await createTestHarness({ plugins: adminPlugins({ platform: { store } }), tenantId: ws });
});
afterEach(async () => { await h.close(); await store.close(); });

it('lists only the apps a credential can see, and refuses calls not made through the gateway', async () => {
  const owner = await issue('owner', [['kanban', 'operator'], ['kanban', 'app-caller'], ['admin', 'app-caller'], ['admin', 'operator']]);
  const reader = await issue('reader', [['admin', 'app-caller']]);
  const listed = await as(owner).call('catalog.list', {}) as { apps: { name: string; canManage: boolean; credentialCount: number }[] };
  expect(listed.apps.map(a => [a.name, a.canManage, a.credentialCount])).toEqual([['admin', true, 2], ['kanban', true, 1]]);
  expect((await as(reader).call('catalog.list', {}) as { apps: { name: string; canManage: boolean }[] }).apps)
    .toEqual([expect.objectContaining({ name: 'admin', canManage: false })]);
  await expect(h.call('catalog.list', {})).rejects.toThrow('through the workspace gateway');
  await expect(h.as({ ...reader.principal, metadata: { credentialId: 'forged' } }).call('catalog.list', {})).rejects.toThrow();
});

it('lets operators disable and enable an app, with a revision check; others are refused', async () => {
  const owner = await issue('owner', [['kanban', 'operator'], ['admin', 'operator']]);
  const caller = await issue('caller', [['kanban', 'app-caller'], ['admin', 'app-caller']]);
  const kanban = await as(owner).call('catalog.get', { appId: ids.kanban }) as { revision: number; tools: unknown[] };
  expect(kanban.tools).toHaveLength(1);
  await expect(as(caller).call('lifecycle.disable', { appId: ids.kanban, expectedRevision: kanban.revision })).rejects.toThrow('do not manage');
  const disabled = await as(owner).call('lifecycle.disable', { appId: ids.kanban, expectedRevision: kanban.revision }) as { state: string; revision: number };
  expect(disabled.state).toBe('disabled');
  expect((await store.snapshot(ws))!.apps.find(a => a.appId === ids.kanban)!.state).toBe('disabled');
  await expect(as(owner).call('lifecycle.enable', { appId: ids.kanban, expectedRevision: kanban.revision })).rejects.toThrow('changed since');
  expect(await as(owner).call('lifecycle.enable', { appId: ids.kanban, expectedRevision: disabled.revision })).toMatchObject({ state: 'idle' });
  const admin = await as(owner).call('catalog.get', { appId: ids.admin }) as { revision: number };
  await expect(as(owner).call('lifecycle.disable', { appId: ids.admin, expectedRevision: admin.revision })).rejects.toThrow('cannot disable itself');
});

it('issues tokens to people only, and revokes with the right checks', async () => {
  const owner = await issue('owner', [['kanban', 'operator'], ['admin', 'operator']]);
  const kanbanOnly = await issue('kanban-op', [['kanban', 'operator']]);
  const issued = await as(owner).call('access.issue', { appId: ids.kanban, name: 'codex', actorType: 'agent', role: 'app-caller', expiresInDays: 7 }) as
    { token: string; credential: { id: string; revision: number; scopes: string[] } };
  expect(issued.token.length).toBeGreaterThan(20);
  expect(issued.credential.scopes).toEqual(['kanban:*']);
  await expect(as(owner, { actorType: 'agent' }).call('access.issue', { appId: ids.kanban, name: 'x', actorType: 'agent', role: 'app-caller', expiresInDays: 1 }))
    .rejects.toThrow('Only a person');
  const listed = await as(owner).call('access.list', { appId: ids.kanban }) as { name: string; isYou: boolean }[];
  expect(listed.map(c => [c.name, c.isYou])).toEqual(expect.arrayContaining([['owner', true], ['codex', false], ['kanban-op', false]]));
  // kanban-op manages kanban but not admin, so it cannot revoke a credential that also reaches admin.
  await expect(as(kanbanOnly).call('access.revoke', { credentialId: owner.id, expectedRevision: owner.revision })).rejects.toThrow('every app');
  await expect(as(owner).call('access.revoke', { credentialId: owner.id, expectedRevision: owner.revision })).rejects.toThrow('you are using');
  expect(await as(kanbanOnly).call('access.revoke', { credentialId: issued.credential.id, expectedRevision: issued.credential.revision }))
    .toMatchObject({ revoked: true });
  expect(await as(owner).call('workspace.whoami', {})).toMatchObject({ workspaceId: ws, name: 'owner' });
});

it('refuses control actions when the app is not connected to a gateway', async () => {
  const bare = await createTestHarness({ plugins: adminPlugins(), tenantId: ws });
  try { await expect(bare.call('catalog.list', {})).rejects.toThrow('not connected'); } finally { await bare.close(); }
});

const viewAction = (extra: object = {}) =>
  ({ generated: false, effect: 'read', inputSchema: { type: 'object', properties: {} }, presentation: { view: 'board' }, ...extra });
const boardView = (app: string, callableTargets: string[]) => ({ board: { protocolVersion: 1, id: 'board', kind: 'custom', propsSchema: {},
  resourceUri: `ui://${app}/board@1.0.0`, version: '1.0.0', callableTargets, fallback: 'text', integrity: 'sha256:x' } });
type Detail = { open: { target: string; name: string; view: { resourceUri: string; callable: { target: string }[] } } | null };

/** Adds an app with a board view and returns its record, plus a person who may call and operate it. */
async function board(actions: Record<string, object>, name = 'board', appId = 'app_board0001') {
  const base = registration(name);
  const app = await store.putApp({ workspaceId: ws, appId, activeRelease: 'rel_demo000001', state: 'ready',
    registration: { ...base, manifest: { ...base.manifest, actions, views: boardView(name, Object.keys(actions)) } as never } }, null);
  const grants = (['app-caller', 'operator'] as const).map(role => ({ workspaceId: ws, appId, role }));
  const { credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), grants,
    principal: { orgId: ws, actorId: `person-${appId}`, actorType: 'human', roles: [], scopes: [...ADMIN_SCOPES] } });
  const person = await store.putCredential(credential, null);
  return { app, person, open: async () => (await as(person).call('catalog.get', { appId }) as Detail).open };
}

it('opens an app with a read view that needs no input, preferring getWorkspace', async () => {
  const single = await board({ 'tracker.getBoard': viewAction() });
  expect(await single.open()).toMatchObject({ target: 'tracker.getBoard', name: 'board__tracker_get_board',
    view: { resourceUri: 'ui://board/board@1.0.0', callable: [{ target: 'tracker.getBoard' }] } });
  const several = await board({ 'pipeline.list': viewAction(), 'pipeline.getWorkspace': viewAction() }, 'pipe', 'app_pipe00001');
  expect(await several.open()).toMatchObject({ target: 'pipeline.getWorkspace' });
});

it('has no entry view for apps without one it can open without input', async () => {
  const owner = await issue('owner', [['kanban', 'app-caller']]);
  expect((await as(owner).call('catalog.get', { appId: ids.kanban }) as Detail).open).toBeNull(); // no views
  const unfit = await board({
    'cards.get': viewAction({ inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }),
    'cards.add': viewAction({ effect: 'write' }),
  });
  expect(await unfit.open()).toBeNull();
});

it('does not open disabled apps, the admin app, or apps the caller cannot call', async () => {
  const ready = await board({ 'tracker.getBoard': viewAction() });
  const { credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: [{ workspaceId: ws, appId: ready.app.appId, role: 'operator' }],
    principal: { orgId: ws, actorId: 'operator-only', actorType: 'human', roles: [], scopes: [...ADMIN_SCOPES] } });
  const operator = await store.putCredential(credential, null);
  expect((await as(operator).call('catalog.get', { appId: ready.app.appId }) as Detail).open).toBeNull();

  expect(await ready.open()).not.toBeNull();
  await store.putApp({ workspaceId: ws, appId: ready.app.appId, registration: ready.app.registration,
    activeRelease: ready.app.activeRelease, state: 'disabled' }, ready.app.revision);
  expect(await ready.open()).toBeNull();

  const admin = (await store.snapshot(ws))!.apps.find(a => a.appId === ids.admin)!;
  await store.putApp({ workspaceId: ws, appId: admin.appId, activeRelease: admin.activeRelease, state: 'ready',
    registration: { ...admin.registration, manifest: { ...admin.registration.manifest,
      actions: { 'preview.show': viewAction() }, views: boardView('admin', ['preview.show']) } as never } }, admin.revision);
  const owner = await issue('owner', [['admin', 'app-caller']]);
  expect((await as(owner).call('catalog.get', { appId: ids.admin }) as Detail).open).toBeNull();
});
