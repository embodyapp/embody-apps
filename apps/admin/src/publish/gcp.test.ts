import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@embody/testing';
import type { Principal } from '@embody/core';
import { MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import { TEMPLATES } from '@embody-apps/spec-runtime/templates';
import { ADMIN_SCOPES, adminPlugins } from '../plugins.js';
import { gcpProvider, runServiceId } from './providers/gcp.js';
import type { DeploymentSummary, TargetView } from './plugin.js';
import type { Draft } from '../builder/spec.js';
import { appKey } from '@embody-apps/platform';
import { config, fakeGcp, GATEWAY } from './fake-gcp.js';

let gcp: ReturnType<typeof fakeGcp>;
beforeEach(() => { gcp = fakeGcp(); });

it('checks a project, then runs, stops and deletes Cloud Run services from the spec runtime image', async () => {
  const provider = gcpProvider(config, gcp.environment);
  expect(provider.id).toBe('gcp-embody-test-europe-north1');
  const check = await provider.check();
  expect(check.steps.map(s => [s.name, s.ok])).toEqual([['Credentials', true], ['Cloud Run', true], ['Image', true],
    ['Secrets', true], ['Database', true], ['Deploy dry run', true]]);
  expect([...gcp.secrets.keys()].some(k => k.includes('check'))).toBe(false);
  expect(gcp.databases.provisioned.size).toBe(0);

  const db = await provider.database.provision({ key: 'app_ab12cd34ef56', labels: { 'embody-app': 'app_ab12cd34ef56' } });
  expect(db).toMatchObject({ kind: 'postgres', schema: 'app_ab12cd34ef56', connection: { name: 'app_ab12cd34ef56-database-url' } });
  expect(gcp.secretValue('embody-app_ab12cd34ef56-database-url')).toContain('app_ab12cd34ef56_runtime.ref:');
  expect(gcp.secrets.get('embody-app_ab12cd34ef56-database-url')!.labels).toMatchObject({ 'embody-app': 'app_ab12cd34ef56', 'managed-by': 'embody' });
  // A retried step keeps the password services already use (and adds no secret version).
  const firstUrl = gcp.secretValue('embody-app_ab12cd34ef56-database-url');
  await provider.database.provision({ key: 'app_ab12cd34ef56', labels: { 'embody-app': 'app_ab12cd34ef56' } });
  expect(gcp.secretValue('embody-app_ab12cd34ef56-database-url')).toBe(firstUrl);
  expect(gcp.secrets.get('embody-app_ab12cd34ef56-database-url')!.versions).toHaveLength(1);
  // The retry didn't set the role's password again (a pooler may cache the old verifier).
  expect(gcp.databases.keptPassword).toEqual([false, true]);

  const name = 'app_ab12cd34ef56-rel_0011aabbccdd';
  const spec = { name, image: 'ignored', env: { EMBODY_APP_SPEC: JSON.stringify(TEMPLATES.bookings), EMBODY_APP_VERSION: '0.1.0', DATABASE_SCHEMA: db.schema },
    secrets: { DATABASE_URL: db.connection }, labels: { 'embody-app': 'app_ab12cd34ef56' } };
  expect(await provider.compute.run(spec)).toEqual({ state: 'starting' });
  const created = gcp.services.get(runServiceId(name))!.body;
  expect(runServiceId(name)).toBe('e-app-ab12cd34ef56-rel-0011aabbccdd');
  expect(created.template.serviceAccount).toBe(config.runtimeServiceAccount);
  expect(created.template.containers[0].image).toBe(config.image);
  expect(created.template.scaling).toEqual({ minInstanceCount: 0, maxInstanceCount: 2 });
  expect(created.labels).toMatchObject({ 'embody-app': 'app_ab12cd34ef56', 'managed-by': 'embody' });
  const env = Object.fromEntries(created.template.containers[0].env.map((e: any) => [e.name, e.value ?? e.valueSource.secretKeyRef.secret]));
  // The app's own derived key, not the gateway's.
  expect(gcp.secretValue('embody-app_ab12cd34ef56-gateway-key')).toBe(appKey(Buffer.from('k'.repeat(64)), 'bookings'));
  expect(env).toMatchObject({ GATEWAY_JWT_ISSUER: 'embody-test', GATEWAY_JWT_SECRET: 'embody-app_ab12cd34ef56-gateway-key',
    DATABASE_URL: 'embody-app_ab12cd34ef56-database-url', DATABASE_CA: 'embody-db-ca', DATABASE_SCHEMA: 'app_ab12cd34ef56' });
  expect(JSON.stringify(created)).not.toContain('k'.repeat(64)); // the key is a secret reference, never a value

  expect(await provider.compute.run(spec)).toEqual({ state: 'starting' }); // still reconciling
  const running = await provider.compute.run(spec);
  expect(running).toEqual({ state: 'running', endpoint: 'https://e-app-ab12cd34ef56-rel-0011aabbccdd-xyz.a.run.app' });
  // Only the gateway may invoke it; a public binding left from before is removed.
  expect(gcp.services.get(runServiceId(name))!.invokers).toEqual([GATEWAY]);
  gcp.services.get(runServiceId(name))!.invokers = ['allUsers', GATEWAY];
  await provider.compute.run(spec);
  expect(gcp.services.get(runServiceId(name))!.invokers).toEqual([GATEWAY]);
  const registration = await provider.compute.registration(name);
  expect(registration).toMatchObject({ appId: 'bookings', endpoint: running.endpoint, healthCheckUrl: `${running.endpoint}/health` });
  expect(Object.keys(registration.manifest.actions)).toContain('bookings.confirm');

  await provider.compute.stop(name);
  expect(await provider.compute.status(name)).toEqual({ state: 'stopped' });
  expect((await provider.compute.run(spec)).state).toBe('running');
  await provider.compute.delete(name);
  await provider.compute.delete(name);
  expect(await provider.compute.status(name)).toEqual({ state: 'missing' });
  await provider.database.drop(db.schema);
  expect(gcp.databases.dropped).toContain('app_ab12cd34ef56');
  expect(gcp.secrets.has('embody-app_ab12cd34ef56-database-url')).toBe(false);
  expect(gcp.secrets.has('embody-app_ab12cd34ef56-gateway-key')).toBe(false);
});

it('reports the failing step when the image is missing', async () => {
  gcp.failImage(true);
  const check = await gcpProvider(config, gcp.environment).check();
  expect(check.ok).toBe(false);
  expect(check.steps.at(-1)).toMatchObject({ name: 'Image', ok: false, detail: expect.stringContaining('not in Artifact Registry') });
});

describe('publishing to a Google Cloud target', () => {
  const ws = 'ws_gcp000001';
  let store: GatewayStore;
  let h: TestHarness;
  beforeEach(async () => {
    store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
    await store.createWorkspace(ws);
    await store.putApp({ workspaceId: ws, appId: 'app_admin0001', activeRelease: 'rel_demo000001', state: 'ready', registration: {
      protocolVersion: 1, appId: 'admin', version: '0.1.0', endpoint: 'http://127.0.0.1:18083', healthCheckUrl: 'http://127.0.0.1:18083/health',
      manifest: { protocolVersion: 1, plugins: [{ id: 'admin', version: '0.1.0' }], entities: {}, eventSubscriptions: [], actions: {} } } }, null);
    h = await createTestHarness({ tenantId: ws, plugins: adminPlugins({ platform: { store }, gcp: gcp.environment }) });
  });
  afterEach(async () => { await h.close(); await store.close(); });
  async function person(actorType: Principal['actorType'] = 'human') {
    const { credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      grants: (['app-caller', 'operator'] as const).map(role => ({ workspaceId: ws, appId: 'app_admin0001', role })),
      principal: { orgId: ws, actorId: `p-${actorType}`, actorType, roles: [], scopes: [...ADMIN_SCOPES] } });
    const saved = await store.putCredential(credential, null);
    return h.as({ ...saved.principal, metadata: { credentialId: saved.id } });
  }

  it('needs a person to add a target and a passing check before publishing, then waits for Cloud Run', async () => {
    const owner = await person();
    const agent = await person('agent');
    await expect(agent.call('publish.saveTarget', { kind: 'gcp', config })).rejects.toThrow('Only a person');
    await expect(owner.call('publish.saveTarget', { kind: 'gcp', config: { ...config, image: 'nginx:latest' } })).rejects.toThrow();
    const saved = await owner.call('publish.saveTarget', { kind: 'gcp', config }) as TargetView;
    expect(saved).toMatchObject({ id: 'gcp-embody-test-europe-north1', ready: false, check: null });
    expect(await owner.call('publish.targets', {})).toMatchObject({ kinds: ['gcp'], targets: [expect.objectContaining({ id: saved.id, ready: false })] });

    const draft = await owner.call('drafts.save', { spec: TEMPLATES.tickets as Draft }) as { id: string };
    await expect(owner.call('publish.deploy', { draftId: draft.id, target: saved.id })).rejects.toThrow('connection check');
    expect(await owner.call('publish.check', { target: saved.id })).toMatchObject({ ok: true });
    expect((await owner.call('publish.targets', {}) as { targets: TargetView[] }).targets[0]).toMatchObject({ ready: true });

    const started = await owner.call('publish.deploy', { draftId: draft.id, target: saved.id }) as DeploymentSummary;
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      await h.tickOutbox();
      const status = (await agent.call('publish.status', { deploymentId: started.id }) as DeploymentSummary).status;
      seen.push(status);
      if (status === 'live' || status === 'failed') break;
    }
    // "deploying" lasts while Cloud Run reconciles; the history records each status once.
    expect(seen.filter(s => s === 'deploying').length).toBeGreaterThan(1);
    const live = await owner.call('publish.status', { deploymentId: started.id }) as DeploymentSummary;
    expect(live).toMatchObject({ status: 'live', running: true, target: saved.id, error: null });
    expect(live.history.map(s => s.status)).toEqual(['pending', 'provisioning', 'deploying', 'registering', 'live']);
    const app = (await store.snapshot(ws))!.apps.find(a => a.appId === started.appId)!;
    expect(app.registration.endpoint).toMatch(/^https:\/\/e-app-[a-z0-9]+-rel-[a-z0-9]+-xyz\.a\.run\.app$/);
    expect(gcp.databases.provisioned.has(started.appId)).toBe(true);

    // A changed config needs a new check; a target in use can't be removed.
    await owner.call('publish.saveTarget', { kind: 'gcp', config: { ...config, impersonate: 'deployer@embody-test.iam.gserviceaccount.com' } });
    expect((await owner.call('publish.targets', {}) as { targets: TargetView[] }).targets[0]).toMatchObject({ ready: false });
    await expect(owner.call('publish.removeTarget', { target: saved.id })).rejects.toThrow('tickets');

    expect(await owner.call('publish.delete', { deploymentId: started.id, confirmName: 'tickets' })).toMatchObject({ status: 'deleted' });
    expect(gcp.services.size).toBe(0);
    expect(gcp.databases.provisioned.size).toBe(0);
    expect([...gcp.secrets.keys()].filter(k => k.startsWith(`embody-${started.appId}`))).toEqual([]);
    expect(await owner.call('publish.removeTarget', { target: saved.id })).toEqual({ removed: true });
  });
});
