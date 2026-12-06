import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHarness, type TestHarness } from '@embody/testing';
import type { Principal } from '@embody/core';
import { MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import { appendRelease, fileArtifactStore, MemoryReleaseStore } from '@embody-apps/platform';
import { ADMIN_SCOPES, adminPlugins } from '../plugins.js';
import { readNotes } from './plugin.js';
import { readSource } from './source.js';
import type { CodeAgent } from './agent.js';

const ws = 'ws_code00001';
const kanbanId = 'app_kanban0001';
let dir: string;
let store: GatewayStore;
let releases: MemoryReleaseStore;
let h: TestHarness;
let restarts: number;
let builds: string[];
let failChecks: boolean;
const agentCalls: { request: string; sessionId: string | null }[] = [];
/** Stands in for Claude Code: edits the app's folder like the request says. */
const agent: CodeAgent = async ({ app, request, sessionId }) => {
  agentCalls.push({ request, sessionId });
  if (request.includes('nothing')) return { sessionId: 's1', reply: 'Nothing to do.' };
  await writeFile(join(app.dir, 'src', 'board.ts'), `export const due = true; // ${request}\n`);
  await writeFile(join(app.dir, 'src', 'due.ts'), 'export const label = "Due";\n');
  return { sessionId: 's1', reply: 'Cards have a due date now.' };
};
const until = async <T>(fn: () => Promise<T>, done: (value: T) => boolean) => {
  for (let i = 0; i < 100; i++) { const value = await fn(); if (done(value)) return value; await new Promise(r => setTimeout(r, 20)); }
  throw new Error('Timed out');
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'admin-code-'));
  const appDir = join(dir, 'apps', 'kanban');
  await mkdir(join(appDir, 'src'), { recursive: true });
  await mkdir(join(appDir, 'node_modules', 'x'), { recursive: true });
  await writeFile(join(appDir, 'src', 'board.ts'), 'export const due = false;\n');
  await writeFile(join(appDir, 'node_modules', 'x', 'index.js'), 'ignored');
  store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  const registration = (appId: string, port: number) => ({ protocolVersion: 1 as const, appId, version: '0.1.0', endpoint: `http://127.0.0.1:${port}`,
    healthCheckUrl: `http://127.0.0.1:${port}/health`, manifest: { protocolVersion: 1 as const, plugins: [{ id: appId, version: '0.1.0' }], entities: {}, eventSubscriptions: [], actions: {} } });
  await store.putApp({ workspaceId: ws, appId: 'app_admin0001', activeRelease: 'rel_demo000001', state: 'ready', registration: registration('admin', 18083) }, null);
  await store.putApp({ workspaceId: ws, appId: kanbanId, activeRelease: 'rel_demo000001', state: 'ready', registration: registration('kanban', 18081) }, null);
  releases = new MemoryReleaseStore();
  restarts = 0; builds = []; failChecks = false; agentCalls.length = 0;
  h = await createTestHarness({ tenantId: ws, plugins: adminPlugins({ platform: { store, releases },
    code: { root: dir, apps: [{ name: 'kanban', dir: appDir, pkg: '@embody-apps/kanban' }], artifacts: fileArtifactStore(join(dir, 'blobs')),
      notesFile: join(dir, 'notes.json'), restart: () => { restarts++; }, agent,
      checks: async () => [{ name: 'typecheck', ok: true, output: '' }, { name: 'test', ok: !failChecks, output: failChecks ? '1 failed' : '' }],
      build: async app => { builds.push(app.name); } } }) });
});
afterEach(async () => { await h.close(); await store.close(); await rm(dir, { recursive: true, force: true }); });

async function person(actorType: Principal['actorType'] = 'human', role: 'operator' | 'app-caller' = 'operator') {
  const { credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: ['app_admin0001', kanbanId].flatMap(appId => (['app-caller', role] as const).map(r => ({ workspaceId: ws, appId, role: r }))),
    principal: { orgId: ws, actorId: `p-${actorType}-${role}`, actorType, roles: [], scopes: [...ADMIN_SCOPES] } });
  const saved = await store.putCredential(credential, null);
  return h.as({ ...saved.principal, metadata: { credentialId: saved.id } });
}

it('edits a code app: the agent changes its source, checks run, publishing keeps the source and restarts', async () => {
  const owner = await person();
  expect(await owner.call('code.target', { appId: kanbanId })).toMatchObject({ code: true, edit: null });
  expect(await owner.call('code.target', { appId: 'app_admin0001' })).toMatchObject({ code: false });
  const started = await owner.call('code.start', { appId: kanbanId, request: 'Add a due date to cards' }) as { id: string; status: string };
  expect(started.status).toBe('working');
  await expect(owner.call('code.start', { appId: kanbanId, request: 'Something else' })).rejects.toThrow('open edit');
  const ready = await until(() => owner.call('code.get', { editId: started.id }) as Promise<any>, e => e.status !== 'working');
  expect(ready).toMatchObject({ status: 'ready', canPublish: true, checks: [{ name: 'typecheck', ok: true }, { name: 'test', ok: true }],
    changes: [{ path: 'src/board.ts', change: 'modified' }, { path: 'src/due.ts', change: 'added' }] });
  expect(ready.diff).toContain('+export const due = true;');
  expect(ready.messages.map((m: any) => m.role)).toEqual(['user', 'assistant']);

  // Another turn continues the agent's session.
  await owner.call('code.reply', { editId: started.id, request: 'Also label it' });
  await until(() => owner.call('code.get', { editId: started.id }) as Promise<any>, e => e.status !== 'working');
  expect(agentCalls.at(-1)).toEqual({ request: 'Also label it', sessionId: 's1' });

  const published = await owner.call('code.publish', { editId: started.id }) as any;
  expect(published).toMatchObject({ status: 'published', restarting: true });
  expect(builds).toEqual(['kanban']);
  await new Promise(r => setTimeout(r, 400));
  expect(restarts).toBe(1);
  const notes = await readNotes(join(dir, 'notes.json'));
  expect(notes.kanban).toMatchObject({ createdBy: 'p-human-operator', changes: ['Add a due date to cards', 'Also label it'] });
  expect(notes.kanban!.source).toMatch(/^sha256:/);
});

it('refuses publishing failing checks, discards back to the start, and keeps agents and callers out', async () => {
  const owner = await person();
  failChecks = true;
  const started = await owner.call('code.start', { appId: kanbanId, request: 'Add a due date' }) as { id: string };
  const ready = await until(() => owner.call('code.get', { editId: started.id }) as Promise<any>, e => e.status !== 'working');
  expect(ready.canPublish).toBe(false);
  await expect(owner.call('code.publish', { editId: started.id })).rejects.toThrow('typecheck and tests');
  await owner.call('code.discard', { editId: started.id });
  expect(await readFile(join(dir, 'apps', 'kanban', 'src', 'board.ts'), 'utf8')).toBe('export const due = false;\n');
  expect(Object.keys(await readSource(join(dir, 'apps', 'kanban')))).toEqual(['src/board.ts']); // the added file is gone, node_modules untouched
  await expect((await person('agent')).call('code.start', { appId: kanbanId, request: 'Add a due date' })).rejects.toThrow('Only a person');
  await expect((await person('human', 'app-caller')).call('code.start', { appId: kanbanId, request: 'Add a due date' })).rejects.toThrow('do not manage');
});

it('rolls a code app back to a kept version from Versions: its source, a build and a restart', async () => {
  const owner = await person();
  const appDir = join(dir, 'apps', 'kanban');
  const old = await fileArtifactStore(join(dir, 'blobs')).put(JSON.stringify(await readSource(appDir)));
  const at = new Date().toISOString();
  const base = { name: 'kanban', title: 'Kanban', source: 'bundled' as const, manifestHash: null, runner: { provider: 'gateway-image' },
    migrations: { remap: [], clear: [], deleted: [] }, changes: [], baseReleaseId: null, createdBy: 'gateway', createdAt: at, registration: null };
  const v1 = await appendRelease(releases, ws, kanbanId, { ...base, artifact: { kind: 'bundle', digest: `sha256:${'1'.repeat(64)}` }, ref: { source: old.digest }, state: 'kept' }, at);
  await appendRelease(releases, ws, kanbanId, { ...base, artifact: { kind: 'bundle', digest: `sha256:${'2'.repeat(64)}` }, ref: {}, state: 'live' }, at);
  const app = (await store.snapshot(ws))!.apps.find(a => a.appId === kanbanId)!;
  await store.putApp({ ...app, activeRelease: (await releases.latest(ws, kanbanId))!.releaseId }, app.revision);
  const versions = await owner.call('publish.versions', { appId: kanbanId }) as any;
  expect(versions.items.map((r: any) => [r.version, r.rollbackBlocked])).toEqual([[2, 'This is the live version.'], [1, null]]);
  await writeFile(join(appDir, 'src', 'board.ts'), 'export const due = "changed";\n');
  expect(await owner.call('publish.rollbackTo', { appId: kanbanId, releaseId: v1.releaseId })).toBeNull();
  expect(await readFile(join(appDir, 'src', 'board.ts'), 'utf8')).toBe('export const due = false;\n');
  expect(builds).toEqual(['kanban']);
  expect((await readNotes(join(dir, 'notes.json'))).kanban).toMatchObject({ changes: ['Rolled back to v1'], source: old.digest });
});
