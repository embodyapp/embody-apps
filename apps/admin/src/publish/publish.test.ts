import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHarness, type TestHarness } from '@embody/testing';
import { Kernel, type Principal } from '@embody/core';
import { compileHostPresentation } from '@embody/host';
import { MemoryGatewayStore, newCredential, type GatewayStore, type Registration } from '@embody/gateway';
import { TEMPLATES } from '@embody-apps/spec-runtime/templates';
import { ADMIN_SCOPES, adminPlugins } from '../plugins.js';
import { localProvider, type LocalRunner } from './providers/local.js';
import type { DeploymentSummary } from './plugin.js';
import type { Draft } from '../builder/spec.js';

const ws = 'ws_publish001';
const adminId = 'app_admin0001';
let dir: string;
let store: GatewayStore;
let h: TestHarness;
let local: ReturnType<typeof localProvider>;
let running: Map<string, Registration>;
let kernels: Map<string, Kernel>;
let failNext: string | null;
let endpoints = 0;

/** Boots each app's kernel and keeps it running, like a real host would serve it. */
const runner: LocalRunner = {
  async addApp({ definition, storage }) {
    if (failNext) { const message = failNext; failNext = null; throw new Error(message); }
    const kernel = new Kernel({ plugins: definition.plugins, storage });
    await kernel.boot();
    const manifest = compileHostPresentation(definition, kernel.manifest).manifest;
    const endpoint = `http://127.0.0.1:${19000 + endpoints++}`;
    const registration = { protocolVersion: 1 as const, appId: definition.appId, version: definition.version,
      endpoint, healthCheckUrl: `${endpoint}/health`, manifest };
    running.set(endpoint, registration);
    kernels.set(endpoint, kernel);
    return registration;
  },
  async removeApp(endpoint) {
    // The storage belongs to the provider, which closes it; the kernel only stops serving.
    kernels.delete(endpoint);
    return running.delete(endpoint);
  },
};
/** Calls a published app's action on the release the catalog points at, as a person would. */
async function appCall(appId: string, target: string, input: object = {}) {
  const app = (await catalog()).find(a => a.appId === appId)!;
  const kernel = kernels.get(app.registration.endpoint);
  if (!kernel) throw new Error('The live release is not running');
  return kernel.execute(target, input, { orgId: ws, actorId: 'owner', actorType: 'human', roles: [], scopes: ['*'] });
}

async function person(actorId: string, roles: ('app-caller' | 'operator')[], actorType: Principal['actorType'] = 'human') {
  const { credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: roles.map(role => ({ workspaceId: ws, appId: adminId, role })),
    principal: { orgId: ws, actorId, actorType, roles: [], scopes: [...ADMIN_SCOPES] } });
  const saved = await store.putCredential(credential, null);
  return h.as({ ...saved.principal, metadata: { credentialId: saved.id } });
}
const save = async (spec: Draft, id?: string) =>
  (await h.call('drafts.save', { spec, ...(id ? { id } : {}) })) as { id: string };
/** Runs queued publish steps the way the gateway does: on requests, one batch at a time. */
async function settle(as: TestHarness, id: string) {
  const seen: string[] = [];
  for (let i = 0; i < 12; i++) {
    await h.tickOutbox();
    const status = (await as.call('publish.status', { deploymentId: id }) as DeploymentSummary).status;
    if (seen.at(-1) !== status) seen.push(status);
    if (['live', 'failed', 'deleted'].includes(status)) break;
  }
  return as.call('publish.status', { deploymentId: id }) as Promise<DeploymentSummary>;
}
const catalog = async () => (await store.snapshot(ws))!.apps;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'admin-publish-'));
  running = new Map();
  kernels = new Map();
  failNext = null;
  store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  await store.putApp({ workspaceId: ws, appId: adminId, activeRelease: 'rel_demo000001', state: 'ready', registration: {
    protocolVersion: 1, appId: 'admin', version: '0.1.0', endpoint: 'http://127.0.0.1:18083', healthCheckUrl: 'http://127.0.0.1:18083/health',
    manifest: { protocolVersion: 1, plugins: [{ id: 'admin', version: '0.1.0' }], entities: {}, eventSubscriptions: [], actions: {} } } }, null);
  h = await createTestHarness({ tenantId: ws, plugins: adminPlugins({ platform: { store },
    deployTargets: [local = localProvider({ dataDir: join(dir, 'apps'), runner })] }) });
});
afterEach(async () => { await h.close(); await store.close(); await rm(dir, { recursive: true, force: true }); });

it('lets only people with the operator role on admin publish, and only valid specs', async () => {
  const draft = await save(TEMPLATES.bookings!);
  const operator = await person('owner', ['app-caller', 'operator']);
  const caller = await person('caller', ['app-caller']);
  const agent = await person('codex', ['app-caller', 'operator'], 'agent');
  await expect(agent.call('publish.deploy', { draftId: draft.id })).rejects.toThrow('Only a person');
  const owner = (await store.listCredentials(ws)).find(c => c.principal.actorId === 'owner')!;
  await expect(h.as({ ...owner.principal, actorType: 'agent', delegation: { subjectId: 'owner', subjectType: 'human' },
    metadata: { credentialId: owner.id } }).call('publish.deploy', { draftId: draft.id })).rejects.toThrow('Only a person');
  await expect(caller.call('publish.deploy', { draftId: draft.id })).rejects.toThrow('operator role on the admin app');
  await expect(operator.call('publish.deploy', { draftId: draft.id, target: 'mars' })).rejects.toThrow('Unknown publish target');

  // Two buttons with one label pass the Builder's checks but cannot run as one app.
  const bookings = TEMPLATES.bookings!;
  const twice = await save({ ...bookings, buttons: [...bookings.buttons, { ...bookings.buttons[0]!, style: 'secondary' }] });
  await expect(operator.call('publish.deploy', { draftId: twice.id })).rejects.toThrow('same action name');
  // Nobody can write deployments or mark a draft deployed directly.
  await expect(operator.call('publish.deployment.create', { data: {} })).rejects.toThrow();
  await expect(operator.call('drafts.draft.update', { id: draft.id, data: { status: 'deployed' } })).rejects.toThrow('Only publishing');
  expect(await operator.call('publish.list', {})).toEqual([]);
  expect(await agent.call('publish.status', { draftId: draft.id })).toBeNull();
  expect(await operator.call('publish.targets', {})).toEqual({ kinds: [], targets: [{ id: 'local', label: 'Local', kind: 'local', builtIn: true, ready: true, check: null, config: null }] });
  expect(await operator.call('publish.check', { target: 'local' })).toMatchObject({ ok: true });
});

it('goes through every status in order, registers the app and is idempotent per version', async () => {
  const draft = await save(TEMPLATES.bookings!);
  const owner = await person('owner', ['app-caller', 'operator']);
  const reader = await person('reader-agent', ['app-caller'], 'agent');
  const started = await owner.call('publish.deploy', { draftId: draft.id }) as DeploymentSummary;
  expect(started).toMatchObject({ status: 'pending', name: 'bookings', title: 'Bookings', running: false });
  expect(started.appId).toMatch(/^app_[a-z0-9]{8,}$/);

  const done = await settle(reader, started.id); // Agents may read status.
  expect(done.history.map(s => s.status)).toEqual(['pending', 'provisioning', 'deploying', 'registering', 'live']);
  expect(done).toMatchObject({ status: 'live', running: true, liveVersion: 1, error: null, canRollback: false });
  expect(done.releases[0]!.releaseId).toMatch(/^rel_[a-z0-9]{8,}$/);

  const app = (await catalog()).find(a => a.appId === started.appId)!;
  expect(app).toMatchObject({ state: 'ready', activeRelease: done.releases[0]!.releaseId, registration: { appId: 'bookings' } });
  expect(Object.keys(app.registration.manifest.actions)).toEqual(expect.arrayContaining(['bookings.booking.list', 'bookings.confirm']));
  // The publisher can now call and operate it, and sees it in the catalog.
  const credential = (await store.listCredentials(ws)).find(c => c.principal.actorId === 'owner')!;
  expect(credential.grants.filter(g => g.appId === app.appId).map(g => g.role).sort()).toEqual(['app-caller', 'operator']);
  expect(credential.principal.scopes).toContain('bookings:*');
  const listed = await owner.call('catalog.list', {}) as { apps: { name: string; state: string }[] };
  expect(listed.apps).toContainEqual(expect.objectContaining({ name: 'bookings', state: 'ready' }));
  expect(await owner.call('drafts.draft.get', { id: draft.id })).toMatchObject({ data: { status: 'deployed' } });

  // The same version again is the same deployment, with nothing new queued or started.
  const again = await owner.call('publish.deploy', { draftId: draft.id }) as DeploymentSummary;
  expect(again).toMatchObject({ id: started.id, status: 'live', version: 1 });
  expect(running.size).toBe(1);
  expect(await owner.call('publish.status', { appId: started.appId })).toMatchObject({ id: started.id });
});

it('records a failed step, and publishing again resumes it', async () => {
  const draft = await save(TEMPLATES['time-off']!);
  const owner = await person('owner', ['app-caller', 'operator']);
  failNext = 'No room for another app';
  const started = await owner.call('publish.deploy', { draftId: draft.id }) as DeploymentSummary;
  const failed = await settle(owner, started.id);
  expect(failed.history.map(s => s.status)).toEqual(['pending', 'provisioning', 'deploying', 'failed']);
  expect(failed).toMatchObject({ status: 'failed', error: 'No room for another app', running: false });
  expect(failed.history.at(-1)!.note).toBe('deploying: No room for another app');
  expect((await catalog()).some(a => a.appId === started.appId)).toBe(false);

  const retried = await owner.call('publish.deploy', { draftId: draft.id }) as DeploymentSummary;
  expect(retried.id).toBe(started.id);
  expect(await settle(owner, started.id)).toMatchObject({ status: 'live', running: true, error: null });
});

it('rolls back to the previous release and deletes everything on delete', async () => {
  const spec = TEMPLATES.tickets!;
  const draft = await save(spec);
  const owner = await person('owner', ['app-caller', 'operator']);
  const first = await owner.call('publish.deploy', { draftId: draft.id }) as DeploymentSummary;
  const v1 = await settle(owner, first.id);
  await save({ ...spec, view: { ...spec.view, title: 'Open tickets' } }, draft.id);
  await owner.call('publish.deploy', { draftId: draft.id });
  const v2 = await settle(owner, first.id);
  expect(v2).toMatchObject({ status: 'live', liveVersion: 2, canRollback: true });
  expect(v2.releases.map(r => r.state)).toEqual(['superseded', 'live']);
  expect(running.size).toBe(1); // The old release is stopped, kept for a rollback.

  const other = await person('other', ['app-caller', 'operator']); // operator on admin, not on tickets
  await expect(other.call('publish.rollback', { deploymentId: first.id })).rejects.toThrow('do not manage');
  const back = await owner.call('publish.rollback', { deploymentId: first.id }) as DeploymentSummary;
  expect(back).toMatchObject({ status: 'live', liveVersion: 1, canRollback: false });
  expect(back.releases.map(r => r.state)).toEqual(['live', 'rolledBack']);
  expect(running.size).toBe(1);
  const app = (await catalog()).find(a => a.appId === first.appId)!;
  expect(app.activeRelease).toBe(v1.releases[0]!.releaseId);
  expect(running.has(app.registration.endpoint)).toBe(true);
  expect(app.registration.endpoint).not.toBe(v2.releases[1]!.endpoint);

  await expect(owner.call('publish.delete', { deploymentId: first.id, confirmName: 'nope' })).rejects.toThrow('Type tickets');
  await expect(other.call('publish.delete', { deploymentId: first.id, confirmName: 'tickets' })).rejects.toThrow('do not manage');
  const deleted = await owner.call('publish.delete', { deploymentId: first.id, confirmName: 'tickets' }) as DeploymentSummary;
  expect(deleted).toMatchObject({ status: 'deleted', running: false });
  expect(running.size).toBe(0);
  expect((await catalog()).find(a => a.appId === first.appId)!.state).toBe('deleted');
  expect((await owner.call('catalog.list', {}) as { apps: { name: string }[] }).apps.map(a => a.name)).toEqual(['admin']);
  expect(await owner.call('drafts.draft.get', { id: draft.id })).toMatchObject({ data: { status: 'editing' } });

  // A deleted app's name stays taken; under a new app id the draft publishes as a new app.
  await expect(owner.call('publish.deploy', { draftId: draft.id })).rejects.toThrow("names can't be reused");
  await save({ ...spec, appId: 'tickets-two' }, draft.id);
  const fresh = await owner.call('publish.deploy', { draftId: draft.id }) as DeploymentSummary;
  expect(fresh.appId).not.toBe(first.appId);
  expect(await settle(owner, fresh.id)).toMatchObject({ status: 'live', name: 'tickets-two' });
});

describe('versions: edit, plan, publish and roll back', () => {
  const bookings = TEMPLATES.bookings!;
  type Row = Record<string, string> & { id: string };
  const rows = async (appId: string) => ((await appCall(appId, 'bookings.booking.list')) as { rows: Row[] }).rows;
  /** v1 with three records: Ana (scheduled), Ben (cancelled, with email) and Cy (cancelled). */
  async function published() {
    const owner = await person('owner', ['app-caller', 'operator']);
    const draft = await save(bookings);
    const started = await owner.call('publish.deploy', { draftId: draft.id }) as DeploymentSummary;
    await settle(owner, started.id);
    for (const [invitee, status, email] of [['Ana', 'scheduled', ''], ['Ben', 'cancelled', 'ben@example.com'], ['Cy', 'cancelled', '']])
      await appCall(started.appId, 'bookings.bookingRecord.create', { data: { invitee, status, date: '2026-12-08', ...(email ? { email } : {}) } });
    return { owner, deploymentId: started.id, appId: started.appId };
  }
  const edit = async (as: TestHarness, deploymentId: string) =>
    (await as.call('publish.edit', { deploymentId }) as { draftId: string; baseVersion: number; created: boolean });
  /** Adds a field and a button, changes a tone, removes `cancelled` and `email`. */
  const changed = (): Draft => ({
    ...bookings,
    entity: { ...bookings.entity, fields: [
      ...bookings.entity.fields.filter(f => f.name !== 'email').map(f => f.name !== 'status' ? f : { ...f,
        choices: f.choices.filter(c => c.value !== 'cancelled').map(c => c.value === 'confirmed' ? { ...c, tone: 'success' as const } : c) }),
      { name: 'notes', label: 'Notes', type: 'text', role: 'detail', choices: [] },
    ] },
    buttons: [...bookings.buttons.filter(b => b.value !== 'cancelled'),
      { label: 'Reopen', field: 'status', value: 'scheduled', style: 'secondary', showWhen: ['completed'] }],
    samples: bookings.samples.map(s => ({ values: s.values.filter(v => v.field !== 'email') })),
  });
  const remap = { choices: [{ field: 'status', value: 'cancelled', to: 'scheduled' }], fields: [] };

  it('opens one edit draft per app, plans with record counts and needs every decision answered', async () => {
    const { owner, deploymentId } = await published();
    const first = await edit(owner, deploymentId);
    expect(first).toMatchObject({ baseVersion: 1, created: true });
    expect(await edit(owner, deploymentId)).toEqual({ ...first, created: false });
    // The app's identity stays fixed while editing, even when the designer renames it.
    await save({ ...changed(), appId: 'other', appName: 'Other', entity: { ...changed().entity, name: 'thing' } }, first.draftId);
    const draft = await owner.call('drafts.draft.get', { id: first.draftId }) as { data: { spec: Draft } };
    expect(draft.data.spec).toMatchObject({ appId: 'bookings', appName: 'Bookings', entity: { name: 'booking' } });
    await expect(owner.call('drafts.draft.update', { id: first.draftId, data: { spec: { ...changed(), appId: 'other' } } })).rejects.toThrow('stay the same');

    const plan = await owner.call('publish.plan', { draftId: first.draftId }) as Record<string, unknown>;
    expect(plan).toMatchObject({ baseVersion: 1, liveVersion: 1, nextVersion: 2, stale: false, unchanged: false, records: 3, refused: [] });
    expect(plan['safe']).toEqual(expect.arrayContaining(['Added the field "Notes" (empty on existing records)', 'Added the button "Reopen"',
      '"Confirmed" is now success', 'Removed the button "Cancel"']));
    expect(plan['decisions']).toEqual([
      expect.objectContaining({ kind: 'removeField', field: 'email', records: 1, required: false }),
      expect.objectContaining({ kind: 'remapChoice', field: 'status', value: 'cancelled', records: 2, required: true,
        options: [{ value: 'scheduled', label: 'Scheduled' }, { value: 'confirmed', label: 'Confirmed' }, { value: 'completed', label: 'Completed' }] }),
    ]);
    const status = await owner.call('publish.status', { draftId: first.draftId }) as DeploymentSummary;
    expect(status.edit).toEqual({ draftId: first.draftId, baseVersion: 1, stale: false });

    await expect(owner.call('publish.deploy', { draftId: first.draftId })).rejects.toThrow('Choose what 2 records with Status "Cancelled" become');
    await expect(owner.call('publish.deploy', { draftId: first.draftId, decisions: { choices: [{ field: 'status', value: 'cancelled', to: 'gone' }] } }))
      .rejects.toThrow("isn't a Status value both versions have");
    // A type change is refused outright.
    await save({ ...changed(), entity: { ...changed().entity, fields: changed().entity.fields.map(f => f.name === 'startTime' ? { ...f, type: 'text' as const } : f) } }, first.draftId);
    expect((await owner.call('publish.plan', { draftId: first.draftId }) as { refused: string[] }).refused[0]).toMatch(/"Start time" can't change from a time to text/);
    await expect(owner.call('publish.deploy', { draftId: first.draftId, decisions: remap })).rejects.toThrow("can't change from a time");
  });

  it('publishes v2 with the remap applied, the removed field hidden and its data kept through a rollback', async () => {
    const { owner, deploymentId, appId } = await published();
    const { draftId } = await edit(owner, deploymentId);
    await save(changed(), draftId);
    await owner.call('publish.deploy', { draftId, decisions: remap });
    const v2 = await settle(owner, deploymentId);
    expect(v2.history.slice(-6).map(s => s.status)).toEqual(['pending', 'provisioning', 'deploying', 'migrating', 'registering', 'live']);
    expect(v2).toMatchObject({ status: 'live', liveVersion: 2, canRollback: true, edit: null });
    expect(v2.releases.map(r => [r.version, r.state, r.publishedBy])).toEqual([[1, 'superseded', 'owner'], [2, 'live', 'owner']]);
    expect(v2.releases[1]!.changes).toEqual(expect.arrayContaining(['Moved Status "cancelled" to "scheduled"', 'Hid "Email" (its data is kept)']));
    expect(await owner.call('drafts.draft.get', { id: draftId })).toMatchObject({ data: { status: 'deployed' } });

    // All three records are there, remapped, the new field empty, and the removed one not shown.
    const after = (await rows(appId)).sort((a, b) => a.invitee!.localeCompare(b.invitee!));
    expect(after.map(r => [r.invitee, r.status, r.notes, r.email])).toEqual([
      ['Ana', 'scheduled', undefined, undefined], ['Ben', 'scheduled', undefined, undefined], ['Cy', 'scheduled', undefined, undefined]]);
    // Old records still update (the new button and a new field), and keep the hidden data.
    const ben = after[1]!.id;
    await appCall(appId, 'bookings.confirm', { id: ben });
    await appCall(appId, 'bookings.mark_completed', { id: ben });
    expect(await appCall(appId, 'bookings.reopen', { id: ben })).toMatchObject({ status: 'scheduled' });
    await appCall(appId, 'bookings.bookingRecord.update', { id: ben, data: { notes: 'Moved twice' } });
    await expect(appCall(appId, 'bookings.bookingRecord.update', { id: ben, data: { email: 'x@example.com' } })).rejects.toThrow('has no field "email"');

    const back = await owner.call('publish.rollback', { deploymentId, releaseId: v2.releases[0]!.releaseId }) as DeploymentSummary;
    expect(back).toMatchObject({ liveVersion: 1 });
    const v1rows = await rows(appId);
    expect(v1rows.find(r => r.id === ben)).toMatchObject({ invitee: 'Ben', email: 'ben@example.com', status: 'scheduled' });
    await appCall(appId, 'bookings.cancel', { id: ben }); // v1's own button still works.
    expect((await rows(appId)).find(r => r.id === ben)!.status).toBe('cancelled');
  });

  it('keeps the old version live when the new one fails before the switch', async () => {
    const { owner, deploymentId, appId } = await published();
    const before = (await catalog()).find(a => a.appId === appId)!;
    const { draftId } = await edit(owner, deploymentId);
    await save(changed(), draftId);
    failNext = 'No room for another app';
    await owner.call('publish.deploy', { draftId, decisions: remap });
    const failed = await settle(owner, deploymentId);
    expect(failed).toMatchObject({ status: 'failed', liveVersion: 1, running: true, error: 'No room for another app' });
    expect(failed.history.at(-1)!.note).toContain('v1 is still live');
    expect((await catalog()).find(a => a.appId === appId)!.activeRelease).toBe(before.activeRelease);
    expect((await rows(appId)).map(r => r.status).sort()).toEqual(['cancelled', 'cancelled', 'scheduled']); // Nothing was remapped.
    // Publishing the same edit again resumes it.
    await owner.call('publish.deploy', { draftId, decisions: remap });
    expect(await settle(owner, deploymentId)).toMatchObject({ status: 'live', liveVersion: 2 });
  });

  it('refuses a stale edit (compare-and-swap) and an edit published twice', async () => {
    const { owner, deploymentId } = await published();
    const a = await edit(owner, deploymentId);
    await save(changed(), a.draftId);
    await owner.call('publish.deploy', { draftId: a.draftId, decisions: remap });
    await settle(owner, deploymentId);
    // The same tab keeps editing the draft it already published: its base (v1) is no longer live.
    await save({ ...changed(), view: { ...changed().view, title: 'All bookings' } }, a.draftId);
    await expect(owner.call('publish.deploy', { draftId: a.draftId, decisions: remap }))
      .rejects.toThrow('The app changed since you started editing: you started from v1, and v2 is live now.');

    const b = await edit(owner, deploymentId);
    expect(b).toMatchObject({ baseVersion: 2, created: true });
    await owner.call('publish.rollback', { deploymentId });
    expect((await owner.call('publish.plan', { draftId: b.draftId }) as { stale: boolean }).stale).toBe(true);
    await save({ ...changed(), view: { ...changed().view, title: 'Bookings' } }, b.draftId);
    await expect(owner.call('publish.deploy', { draftId: b.draftId })).rejects.toThrow('v1 is live now');
    const fresh = await owner.call('publish.edit', { deploymentId, restart: true }) as { draftId: string; baseVersion: number };
    expect(fresh).toMatchObject({ baseVersion: 1 });
    expect(await owner.call('drafts.draft.get', { id: b.draftId })).toMatchObject({ data: { status: 'discarded' } });
  });

  it('rolls back from v3 to v1, and refuses a rollback after data was deleted', async () => {
    const { owner, deploymentId, appId } = await published();
    const publish = async (spec: Draft, decisions?: object) => {
      const { draftId } = await edit(owner, deploymentId);
      await save(spec, draftId);
      await owner.call('publish.deploy', { draftId, ...(decisions ? { decisions } : {}) });
      return settle(owner, deploymentId);
    };
    await publish({ ...bookings, view: { ...bookings.view, title: 'Bookings v2' } });
    const v3 = await publish({ ...bookings, view: { ...bookings.view, title: 'Bookings v3' } });
    expect(v3.releases.map(r => r.state)).toEqual(['superseded', 'superseded', 'live']);
    const v1 = await owner.call('publish.rollback', { deploymentId, releaseId: v3.releases[0]!.releaseId }) as DeploymentSummary;
    expect(v1.releases.map(r => r.state)).toEqual(['live', 'superseded', 'rolledBack']);
    expect(running.size).toBe(1);
    expect((await catalog()).find(a => a.appId === appId)!.activeRelease).toBe(v3.releases[0]!.releaseId);
    expect(await rows(appId)).toHaveLength(3);
    await expect(owner.call('publish.rollback', { deploymentId, releaseId: v3.releases[2]!.releaseId })).rejects.toThrow("isn't earlier");

    // v4 deletes the email data: rolling back to any version that shows email is refused.
    const v4 = await publish({ ...bookings, entity: { ...bookings.entity, fields: bookings.entity.fields.filter(f => f.name !== 'email') },
      samples: bookings.samples.map(s => ({ values: s.values.filter(v => v.field !== 'email') })) }, { fields: [{ field: 'email', action: 'delete' }] });
    expect(v4.releases.at(-1)).toMatchObject({ version: 4, state: 'live', deleted: ['email'] });
    expect(v4.releases.find(r => r.version === 1)!.rollbackBlocked).toBe('v4 deleted the data of "Email", which v1 shows.');
    await expect(owner.call('publish.rollback', { deploymentId })).rejects.toThrow("Can't roll back to v3: v4 deleted the data of \"Email\"");
    expect((await rows(appId)).every(r => r.email === undefined)).toBe(true);

    // A value the target doesn't list blocks a rollback too.
    const withNoShow = { ...bookings, entity: { ...bookings.entity, fields: bookings.entity.fields.filter(f => f.name !== 'email').map(f => f.name !== 'status' ? f
      : { ...f, choices: [...f.choices, { value: 'noShow', label: 'No show', tone: 'warning' as const }] }) },
      samples: bookings.samples.map(s => ({ values: s.values.filter(v => v.field !== 'email') })) };
    await publish(withNoShow);
    const ana = (await rows(appId)).find(r => r.invitee === 'Ana');
    await appCall(appId, 'bookings.bookingRecord.update', { id: ana!.id, data: { status: 'noShow' } });
    await expect(owner.call('publish.rollback', { deploymentId })).rejects.toThrow('1 record has Status "noShow", which this version doesn\'t list.');
  });

  it('refuses agents and people who do not manage the app', async () => {
    const { owner, deploymentId } = await published();
    const agent = await person('codex', ['app-caller', 'operator'], 'agent');
    const other = await person('other', ['app-caller', 'operator']);
    await expect(agent.call('publish.edit', { deploymentId })).rejects.toThrow('Only a person');
    await expect(other.call('publish.edit', { deploymentId })).rejects.toThrow('do not manage');
    const { draftId } = await edit(owner, deploymentId);
    await save(changed(), draftId);
    await expect(agent.call('publish.deploy', { draftId, decisions: remap })).rejects.toThrow('Only a person');
    await expect(other.call('publish.deploy', { draftId, decisions: remap })).rejects.toThrow('do not manage');
    await owner.call('publish.deploy', { draftId, decisions: remap });
    await settle(owner, deploymentId);
    await expect(agent.call('publish.rollback', { deploymentId })).rejects.toThrow('Only a person');
    // Agents may still read the plan and status.
    expect(await agent.call('publish.status', { deploymentId })).toMatchObject({ liveVersion: 2 });
  });

  it('starts a published app again after it stopped running, with its records', async () => {
    const { owner, deploymentId, appId } = await published();
    const before = await owner.call('publish.status', { deploymentId }) as DeploymentSummary;
    await local.compute.stop(before.releases[0]!.service); // What a restarted local stack leaves behind.
    expect(await owner.call('publish.status', { deploymentId })).toMatchObject({ running: false, liveVersion: 1 });
    const agent = await person('codex', ['app-caller', 'operator'], 'agent');
    await expect(agent.call('publish.resume', { deploymentId })).rejects.toThrow('Only a person');
    const back = await owner.call('publish.resume', { deploymentId }) as DeploymentSummary;
    expect(back).toMatchObject({ status: 'live', running: true, liveVersion: 1 });
    expect(back.history.at(-1)!.note).toBe('started version 1 again');
    expect(await rows(appId)).toHaveLength(3);
  });
});
