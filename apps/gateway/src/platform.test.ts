import { expect, it } from 'vitest';
import { MemoryGatewayStore } from '@embody/gateway';
import { DEMO_APPS, syncCatalog, type BundledRegistration } from './platform.js';

const ws = 'ws_demo0001';
const registration = (appId: string, endpoint: string): BundledRegistration => ({
  protocolVersion: 1, appId, version: '1.0.0', endpoint, healthCheckUrl: `${endpoint}/health`,
  manifest: { protocolVersion: 1, plugins: [{ id: appId, version: '1.0.0' }], entities: {},
    actions: { [`${appId}.ping`]: { generated: false, inputSchema: { type: 'object', properties: {} } } }, eventSubscriptions: [] },
});

it('adds bundled apps once, refreshes endpoints, and never re-enables or resurrects apps', async () => {
  const store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await expect(syncCatalog(store, ws, [registration('kanban', 'http://127.0.0.1:18081')])).rejects.toThrow('not provisioned');
  await store.createWorkspace(ws);
  await syncCatalog(store, ws, [registration('kanban', 'http://127.0.0.1:18081'), registration('crm', 'http://127.0.0.1:18082')]);
  let apps = (await store.snapshot(ws))!.apps;
  expect(apps.map(a => [a.appId, a.state, a.revision])).toEqual([[DEMO_APPS.crm, 'ready', 1], [DEMO_APPS.kanban, 'ready', 1]]);

  // Unchanged registration: no write. Changed endpoint: refreshed, disabled state kept.
  const kanban = apps.find(a => a.appId === DEMO_APPS.kanban)!;
  await store.putApp({ workspaceId: ws, appId: kanban.appId, registration: kanban.registration, activeRelease: kanban.activeRelease, state: 'disabled' }, kanban.revision);
  await syncCatalog(store, ws, [registration('crm', 'http://127.0.0.1:18082')]);
  await syncCatalog(store, ws, [registration('kanban', 'http://127.0.0.1:19081')]);
  apps = (await store.snapshot(ws))!.apps;
  expect(apps.find(a => a.appId === DEMO_APPS.crm)!.revision).toBe(1);
  expect(apps.find(a => a.appId === DEMO_APPS.kanban)).toMatchObject({ state: 'disabled', revision: 3,
    registration: { endpoint: 'http://127.0.0.1:19081' } });

  const crm = apps.find(a => a.appId === DEMO_APPS.crm)!;
  await store.putApp({ workspaceId: ws, appId: crm.appId, registration: crm.registration, activeRelease: crm.activeRelease, state: 'deleted' }, crm.revision);
  await expect(syncCatalog(store, ws, [registration('crm', 'http://127.0.0.1:18082')])).rejects.toThrow('deleted');
  await expect(syncCatalog(store, ws, [registration('other', 'http://127.0.0.1:1')])).rejects.toThrow('No catalog identity');
});
