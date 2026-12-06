import { expect, it } from 'vitest';
import { MemoryGatewayStore } from '@embody/gateway';
import { MemoryReleaseStore } from '@embody-apps/platform';
import { DEMO_APPS, DEMO_RELEASE, syncCatalog, type BundledRegistration } from './platform.js';

const ws = 'ws_demo0001';
const registration = (appId: string, endpoint: string, actions = ['ping']): BundledRegistration => ({
  protocolVersion: 1, appId, version: '1.0.0', endpoint, healthCheckUrl: `${endpoint}/health`,
  manifest: { protocolVersion: 1, plugins: [{ id: appId, version: '1.0.0' }], entities: {},
    actions: Object.fromEntries(actions.map(a => [`${appId}.${a}`, { generated: false, inputSchema: { type: 'object', properties: {} } }])), eventSubscriptions: [] },
});
const bundled = (r: BundledRegistration, digest?: string) => ({ registration: r, source: 'bundled' as const, ...(digest ? { digest } : {}) });
const d = (c: string) => `sha256:${c.repeat(64)}`;

it('adds bundled apps once, refreshes endpoints, and never re-enables or resurrects apps', async () => {
  const store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  const stores = { store, releases: new MemoryReleaseStore() };
  await expect(syncCatalog(stores, ws, [bundled(registration('kanban', 'http://127.0.0.1:18081'))])).rejects.toThrow('not provisioned');
  await store.createWorkspace(ws);
  await syncCatalog(stores, ws, [bundled(registration('kanban', 'http://127.0.0.1:18081')), bundled(registration('crm', 'http://127.0.0.1:18082'))]);
  let apps = (await store.snapshot(ws))!.apps;
  expect(apps.map(a => [a.appId, a.state, a.revision])).toEqual([[DEMO_APPS.crm, 'ready', 1], [DEMO_APPS.kanban, 'ready', 1]]);

  // Unchanged registration: no catalog write. Changed endpoint: refreshed, disabled state kept.
  const kanban = apps.find(a => a.appId === DEMO_APPS.kanban)!;
  await store.putApp({ workspaceId: ws, appId: kanban.appId, registration: kanban.registration, activeRelease: kanban.activeRelease, state: 'disabled' }, kanban.revision);
  await syncCatalog(stores, ws, [bundled(registration('crm', 'http://127.0.0.1:18082'))]);
  await syncCatalog(stores, ws, [bundled(registration('kanban', 'http://127.0.0.1:19081'))]);
  apps = (await store.snapshot(ws))!.apps;
  expect(apps.find(a => a.appId === DEMO_APPS.crm)!.revision).toBe(1);
  expect(apps.find(a => a.appId === DEMO_APPS.kanban)).toMatchObject({ state: 'disabled', revision: 3,
    registration: { endpoint: 'http://127.0.0.1:19081' } });

  const crm = apps.find(a => a.appId === DEMO_APPS.crm)!;
  await store.putApp({ workspaceId: ws, appId: crm.appId, registration: crm.registration, activeRelease: crm.activeRelease, state: 'deleted' }, crm.revision);
  await expect(syncCatalog(stores, ws, [bundled(registration('crm', 'http://127.0.0.1:18082'))])).rejects.toThrow('deleted');
  await expect(syncCatalog(stores, ws, [bundled(registration('other', 'http://127.0.0.1:1'))])).rejects.toThrow('No catalog identity');
});

it('gives each bundled app its own releases: a new build digest is a new version, the same one a new revision', async () => {
  const store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  const releases = new MemoryReleaseStore();
  // Before release tracking every bundled app pointed at the shared demo release.
  await store.putApp({ workspaceId: ws, appId: DEMO_APPS.kanban, registration: registration('kanban', 'http://127.0.0.1:18081'),
    activeRelease: DEMO_RELEASE, state: 'ready' }, null);
  const stores = { store, releases };
  await syncCatalog(stores, ws, [bundled(registration('kanban', 'http://127.0.0.1:18081'), d('a')), bundled(registration('crm', 'http://127.0.0.1:18082'), d('a'))]);
  await syncCatalog(stores, ws, [bundled(registration('kanban', 'http://127.0.0.1:18081'), d('a'))]);
  await syncCatalog(stores, ws, [bundled(registration('kanban', 'http://127.0.0.1:18081', ['ping', 'pong']), d('b'))]);
  const kanban = (await releases.list(ws, DEMO_APPS.kanban)).items;
  expect(kanban.map(r => [r.version, r.state, r.artifact.digest.slice(0, 8)])).toEqual([[3, 'live', 'sha256:b'], [2, 'kept', 'sha256:a'], [1, 'kept', 'unknown']]);
  expect(kanban[0]!.changes).toEqual(['Added kanban.pong']);
  expect(kanban[1]!.revisions).toHaveLength(2);
  expect(kanban[2]).toMatchObject({ releaseId: DEMO_RELEASE, changes: ['Before release tracking'] });
  const crm = (await releases.list(ws, DEMO_APPS.crm)).items;
  expect(crm.map(r => r.version)).toEqual([1]);
  // Kanban and CRM no longer share a release id.
  const apps = (await store.snapshot(ws))!.apps;
  expect(new Set(apps.map(a => a.activeRelease)).size).toBe(2);
  expect(apps.find(a => a.appId === DEMO_APPS.kanban)!.activeRelease).toBe(kanban[0]!.releaseId);
});

it('records who published a code edit, what for, and the kept source on the new release', async () => {
  const store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  const releases = new MemoryReleaseStore();
  const stores = { store, releases };
  await syncCatalog(stores, ws, [{ ...bundled(registration('kanban', 'http://127.0.0.1:18081'), d('a')), sourceDigest: d('5') }]);
  expect((await releases.latest(ws, DEMO_APPS.kanban))!.ref).toEqual({ source: d('5') });
  await syncCatalog(stores, ws, [{ ...bundled(registration('kanban', 'http://127.0.0.1:18081', ['ping', 'due']), d('b')),
    sourceDigest: d('6'), note: { createdBy: 'dana', changes: ['Add a due date to cards'] } }]);
  const v2 = (await releases.latest(ws, DEMO_APPS.kanban))!;
  expect(v2).toMatchObject({ version: 2, createdBy: 'dana', changes: ['Add a due date to cards', 'Added kanban.due'], ref: { source: d('6') } });
});
