import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@embody/testing';
import { MemoryGatewayStore, newCredential, type GatewayStore, type Registration } from '@embody/gateway';
import { appendRelease, MemoryReleaseStore } from '@embody-apps/platform';
import { ADMIN_SCOPES, adminPlugins } from '../plugins.js';
import { runServiceId } from './providers/gcp.js';
import { config, fakeGcp, GATEWAY } from './fake-gcp.js';
import type { ImageSummary } from './images.js';

// Kanban as an image app: its existing catalog id, a service per release, staged then switched,
// rolled back, deleted. Its database is its own (named by a secret), never Publish's.
const ws = 'ws_images0001';
const kanbanId = 'app_kanban0001';
const manifest = (actions: string[]): Registration['manifest'] => ({ protocolVersion: 1, plugins: [{ id: 'tracker', version: '0.1.0' }],
  entities: {}, eventSubscriptions: [], actions: Object.fromEntries(actions.map(a => [a, { kind: 'action', effect: 'read' }])) } as never);
const image = (n: string) => `europe-north1-docker.pkg.dev/embody-test/embody/kanban@sha256:${n.repeat(64)}`;
const bundled = (endpoint: string): Registration => ({ protocolVersion: 1, appId: 'kanban', version: '0.1.0', endpoint, healthCheckUrl: `${endpoint}/health`,
  manifest: manifest(['tracker.getBoard']) });

let gcp: ReturnType<typeof fakeGcp>;
let store: GatewayStore;
let releases: MemoryReleaseStore;
let h: TestHarness;
beforeEach(async () => {
  gcp = fakeGcp({ kanban: manifest(['tracker.getBoard', 'tracker.archiveBoard']) });
  store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  releases = new MemoryReleaseStore();
  await store.createWorkspace(ws);
  await store.putApp({ workspaceId: ws, appId: 'app_admin0001', activeRelease: 'rel_demo000001', state: 'ready', registration: {
    protocolVersion: 1, appId: 'admin', version: '0.1.0', endpoint: 'http://127.0.0.1:18083', healthCheckUrl: 'http://127.0.0.1:18083/health',
    manifest: { protocolVersion: 1, plugins: [{ id: 'admin', version: '0.1.0' }], entities: {}, eventSubscriptions: [], actions: {} } } }, null);
  // Kanban as the gateway bundled it: loopback endpoint, two releases in the log.
  await store.putApp({ workspaceId: ws, appId: kanbanId, activeRelease: 'rel_hosted00002', state: 'ready', registration: bundled('http://127.0.0.1:18081') }, null);
  for (const [releaseId, version] of [['rel_demo000001', 1], ['rel_hosted00002', 2]] as const)
    await appendRelease(releases, ws, kanbanId, { releaseId, version, name: 'kanban', title: 'Kanban', source: 'hosted',
      artifact: { kind: 'bundle', digest: 'sha256:' + String(version).repeat(64) }, manifestHash: null, runner: { provider: 'gateway-image' },
      migrations: { remap: [], clear: [], deleted: [] }, changes: [], baseReleaseId: null, createdBy: 'gateway', createdAt: new Date().toISOString(),
      state: version === 2 ? 'live' : 'kept', ref: {}, registration: null }, new Date().toISOString());
  h = await createTestHarness({ tenantId: ws, plugins: adminPlugins({ platform: { store, releases }, gcp: gcp.environment }) });
});
afterEach(async () => { await h.close(); await store.close(); });

async function person(apps: string[], actorType: 'human' | 'agent' = 'human') {
  const { credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: apps.flatMap(appId => (['app-caller', 'operator'] as const).map(role => ({ workspaceId: ws, appId, role }))),
    principal: { orgId: ws, actorId: `p-${actorType}-${apps.length}`, actorType, roles: [], scopes: [...ADMIN_SCOPES] } });
  const saved = await store.putCredential(credential, null);
  return h.as({ ...saved.principal, metadata: { credentialId: saved.id } });
}
const kanban = async () => (await store.snapshot(ws))!.apps.find(a => a.appId === kanbanId)!;
async function settle(caller: Awaited<ReturnType<typeof person>>, id: string, until: string[]) {
  for (let i = 0; i < 12; i++) {
    await h.tickOutbox();
    const status = (await caller.call('publish.imageStatus', { deploymentId: id }) as ImageSummary).status;
    if (until.includes(status)) return status;
  }
  throw new Error('Did not settle');
}

it('stages an image release next to the live app, switches to it, rolls back and deletes it', async () => {
  const owner = await person(['app_admin0001', kanbanId]);
  const outsider = await person(['app_admin0001']);
  const agent = await person(['app_admin0001', kanbanId], 'agent');
  await owner.call('publish.saveTarget', { kind: 'gcp', config });
  const target = 'gcp-embody-test-europe-north1';
  const input = { appId: kanbanId, name: 'kanban', target, image: image('b'), env: { DATABASE_SCHEMA: 'embody_kanban' },
    secrets: { DATABASE_URL: 'app_kanban0001-database-url' }, activate: false };
  await expect(owner.call('publish.deployImage', input)).rejects.toThrow('connection check');
  expect(await owner.call('publish.check', { target })).toMatchObject({ ok: true });
  await expect(agent.call('publish.deployImage', input)).rejects.toThrow('Only a person');
  await expect(outsider.call('publish.deployImage', input)).rejects.toThrow();
  await expect(owner.call('publish.deployImage', { ...input, name: 'crm' })).rejects.toThrow('named "kanban"');
  await expect(owner.call('publish.deployImage', { ...input, image: 'kanban:latest' })).rejects.toThrow();
  await expect(owner.call('publish.deployImage', { ...input, env: { GATEWAY_JWT_SECRET: 'x' } })).rejects.toThrow('set by Publish');

  // Staged: the service runs, the catalog still points at the bundled Kanban.
  const staged = await owner.call('publish.deployImage', input) as ImageSummary;
  expect(staged).toMatchObject({ appId: kanbanId, status: 'deploying' });
  expect(await settle(owner, staged.id, ['staged', 'failed'])).toBe('staged');
  const v3 = (await owner.call('publish.imageStatus', { appId: kanbanId }) as ImageSummary).releases.at(-1)!;
  expect(v3).toMatchObject({ version: 3, state: 'staged', endpoint: expect.stringMatching(/^https:\/\/e-app-kanban0001-rel-/) });
  const service = gcp.services.get(runServiceId(v3.service))!.body;
  expect(service.template.containers[0].image).toBe(image('b'));
  expect(service.template.scaling).toEqual({ minInstanceCount: 0, maxInstanceCount: 2 });
  const env = Object.fromEntries(service.template.containers[0].env.map((e: any) => [e.name, e.value ?? e.valueSource.secretKeyRef.secret]));
  expect(env).toMatchObject({ EMBODY_APP_NAME: 'kanban', DATABASE_SCHEMA: 'embody_kanban', DATABASE_URL: 'embody-app_kanban0001-database-url',
    GATEWAY_JWT_SECRET: 'embody-app_kanban0001-gateway-key', DATABASE_CA: 'embody-db-ca' });
  expect(gcp.services.get(runServiceId(v3.service))!.invokers).toEqual([GATEWAY]);
  expect((await kanban()).registration.endpoint).toBe('http://127.0.0.1:18081');
  expect(gcp.databases.provisioned.size).toBe(0); // its data is its own

  // Switch: the catalog id, state and grants stay; the manifest is what the running build serves.
  const switched = await owner.call('publish.activateImage', { deploymentId: staged.id }) as ImageSummary;
  expect(switched).toMatchObject({ status: 'live', liveVersion: 3 });
  const live = await kanban();
  expect(live).toMatchObject({ appId: kanbanId, state: 'ready', activeRelease: v3.releaseId });
  expect(live.registration.endpoint).toBe(v3.endpoint);
  expect(Object.keys(live.registration.manifest.actions)).toContain('tracker.archiveBoard');
  const versions = await owner.call('publish.versions', { appId: kanbanId }) as { items: any[]; canRollback: boolean };
  expect(versions.items.map(r => [r.version, r.source, r.state, r.artifact.kind])).toEqual([[3, 'admin', 'live', 'image'], [2, 'hosted', 'kept', 'bundle'], [1, 'hosted', 'kept', 'bundle']]);
  expect(versions.items[1].rollbackBlocked).toContain('gateway image');

  // A gateway rollback to a bundled revision re-registers its own copy; activateImage switches back.
  const bundledAgain = await kanban();
  await store.putApp({ ...bundledAgain, registration: bundled('http://127.0.0.1:18081'), activeRelease: 'rel_hosted00002' }, bundledAgain.revision);
  expect(await owner.call('publish.activateImage', { deploymentId: staged.id })).toMatchObject({ status: 'live', liveVersion: 3 });
  expect((await kanban()).registration.endpoint).toBe(v3.endpoint);

  // v4 goes live directly; v3 is kept (stopped) and can come back.
  const v4 = await owner.call('publish.deployImage', { ...input, image: image('c'), activate: true }) as ImageSummary;
  expect(await settle(owner, v4.id, ['live', 'failed'])).toBe('live');
  const v3Service = runServiceId(v3.service);
  expect(gcp.services.get(v3Service)!.labels['embody-state']).toBe('stopped');
  const afterV4 = await owner.call('publish.versions', { appId: kanbanId }) as { items: any[] };
  expect(afterV4.items[0]).toMatchObject({ version: 4, live: true });
  expect(afterV4.items[1]).toMatchObject({ version: 3, rollbackBlocked: null });
  // The same image again is a no-op.
  expect((await owner.call('publish.deployImage', { ...input, image: image('c') }) as ImageSummary).liveVersion).toBe(4);

  await expect(agent.call('publish.rollbackTo', { appId: kanbanId, releaseId: v3.releaseId })).rejects.toThrow('Only a person');
  expect(await owner.call('publish.rollbackTo', { appId: kanbanId, releaseId: v3.releaseId })).toBeNull();
  expect((await kanban()).activeRelease).toBe(v3.releaseId);
  expect((await kanban()).registration.endpoint).toBe(v3.endpoint);
  const rolled = await owner.call('publish.imageStatus', { appId: kanbanId }) as ImageSummary;
  expect(rolled.releases.map(r => [r.version, r.state])).toEqual([[3, 'live'], [4, 'rolledBack']]);
  expect(rolled.history.at(-1)!.note).toContain('rolled back from version 4 to version 3');

  // Delete: catalog entry deleted, every release's service gone; no database or secret touched.
  await expect(owner.call('publish.deleteImage', { deploymentId: staged.id, confirmName: 'Kanban' })).rejects.toThrow('Type kanban');
  expect(await owner.call('publish.deleteImage', { deploymentId: staged.id, confirmName: 'kanban' })).toMatchObject({ status: 'deleted' });
  expect((await kanban()).state).toBe('deleted');
  expect([...gcp.services.keys()].filter(k => k.startsWith('e-app-kanban0001'))).toEqual([]);
  expect(gcp.databases.dropped.filter(s => !s.startsWith('app_check'))).toEqual([]); // only the connection check's probe
  expect((await releases.list(ws, kanbanId, { limit: 10 })).items.every(r => r.state === 'retired')).toBe(true);
});

it('refuses image releases on the local target and for an app the caller does not manage', async () => {
  const owner = await person(['app_admin0001']);
  await expect(owner.call('publish.deployImage', { appId: kanbanId, name: 'kanban', target: 'local',
    image: image('b') })).rejects.toThrow();
});
