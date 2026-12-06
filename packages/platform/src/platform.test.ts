import { mkdtemp, rm, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { jwtVerify, SignJWT } from 'jose';
import { ConflictError } from '@embody/core';
import { MemoryGatewayStore } from '@embody/gateway';
import { activate, appendRelease, appKey, appKeyBytes, fileArtifactStore, markLive, MemoryReleaseStore, pageOf,
  resignToken, retireAll, rollbackBlocked, treeDigest, type NewRelease, type Release } from './index.js';

const ws = 'ws_test00001';
const at = '2026-12-06T10:00:00.000Z';
const base: NewRelease = { name: 'notes', title: 'Notes', source: 'cli', artifact: { kind: 'spec', digest: `sha256:${'a'.repeat(64)}` },
  manifestHash: null, runner: { provider: 'local', service: 's1' }, migrations: { remap: [], clear: [], deleted: [] },
  changes: ['First version'], baseReleaseId: null, createdBy: 'person', createdAt: at, ref: {}, registration: null };
const dirs: string[] = [];
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'platform-')); dirs.push(dir); return dir; };
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe('release log', () => {
  it('numbers versions per app, is idempotent on the release id and refuses stale writes', async () => {
    const releases = new MemoryReleaseStore();
    const v1 = await appendRelease(releases, ws, 'app_aaaa0001', { ...base, releaseId: 'rel_one11111' }, at);
    const again = await appendRelease(releases, ws, 'app_aaaa0001', { ...base, releaseId: 'rel_one11111' }, at);
    const v2 = await appendRelease(releases, ws, 'app_aaaa0001', base, at);
    const other = await appendRelease(releases, ws, 'app_bbbb0001', base, at);
    expect([v1.version, again.version, v2.version, other.version]).toEqual([1, 1, 2, 1]);
    const { revision, ...rest } = v1;
    await releases.put({ ...rest, state: 'kept' }, revision);
    await expect(releases.put({ ...rest, state: 'failed' }, revision)).rejects.toBeInstanceOf(ConflictError);
    await expect(releases.put({ ...rest, releaseId: 'rel_dupe2222' }, null)).rejects.toThrow('Version 1 exists');
  });

  it('pages newest first with cursors', async () => {
    const releases = new MemoryReleaseStore();
    for (let i = 0; i < 45; i++) await appendRelease(releases, ws, 'app_aaaa0001', base, at);
    const first = await releases.list(ws, 'app_aaaa0001', { limit: 20 });
    const second = await releases.list(ws, 'app_aaaa0001', { limit: 20, cursor: first.nextCursor! });
    const third = await releases.list(ws, 'app_aaaa0001', { limit: 20, cursor: second.nextCursor! });
    expect(first.items.map(r => r.version).slice(0, 2)).toEqual([45, 44]);
    expect(second.items[0]!.version).toBe(25);
    expect(third.items.map(r => r.version)).toEqual([5, 4, 3, 2, 1]);
    expect(third.nextCursor).toBeNull();
  });

  it('switches the catalog and the live marker together, and keeps the old release', async () => {
    const store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
    await store.createWorkspace(ws);
    const releases = new MemoryReleaseStore();
    const registration = { protocolVersion: 1 as const, appId: 'notes', version: '0.1.0', endpoint: 'http://127.0.0.1:9', healthCheckUrl: 'http://127.0.0.1:9/health',
      manifest: { protocolVersion: 1, plugins: [], actions: {}, entities: {}, events: {} } as never };
    const v1 = await appendRelease(releases, ws, 'app_aaaa0001', base, at);
    const entry = await activate({ store, releases }, { workspaceId: ws, appId: 'app_aaaa0001', current: null }, v1, registration, at);
    const v2 = await appendRelease(releases, ws, 'app_aaaa0001', base, at);
    await activate({ store, releases }, { workspaceId: ws, appId: 'app_aaaa0001', current: entry }, v2, registration, at);
    // A second writer that read the catalog before the switch loses.
    await expect(activate({ store, releases }, { workspaceId: ws, appId: 'app_aaaa0001', current: entry }, v1, registration, at)).rejects.toBeInstanceOf(ConflictError);
    expect((await store.snapshot(ws))!.apps[0]!.activeRelease).toBe(v2.releaseId);
    expect((await releases.get(ws, 'app_aaaa0001', v1.releaseId))!.state).toBe('kept');
    expect((await releases.liveOf(ws, ['app_aaaa0001'])).get('app_aaaa0001')!.releaseId).toBe(v2.releaseId);
    await markLive(releases, ws, 'app_aaaa0001', v1.releaseId, at);
    expect((await releases.get(ws, 'app_aaaa0001', v2.releaseId))!.state).toBe('kept');
    await retireAll(releases, ws, 'app_aaaa0001');
    expect((await releases.list(ws, 'app_aaaa0001')).items.every(r => r.state === 'retired')).toBe(true);
  });

  it('survives a restart when kept in a file', async () => {
    const file = join(await temp(), 'releases.json');
    const first = new MemoryReleaseStore(file);
    await appendRelease(first, ws, 'app_aaaa0001', base, at);
    await first.close();
    expect((await new MemoryReleaseStore(file).latest(ws, 'app_aaaa0001'))!.version).toBe(1);
  });

  it('says why a rollback is not offered', () => {
    const release = (patch: Partial<Release>): Release => ({ ...base, workspaceId: ws, appId: 'app_aaaa0001', releaseId: 'rel_x0000000', version: 1,
      revision: 1, state: 'kept', liveAt: at, revisions: [], ...patch } as Release);
    const live = release({ version: 3, state: 'live' });
    expect(rollbackBlocked(release({}), live, [])).toBeNull();
    expect(rollbackBlocked(release({ source: 'bundled', runner: { provider: 'gateway-image' } }), live, [])).toMatch(/gateway image/);
    expect(rollbackBlocked(release({ runner: { provider: 'external' } }), live, [])).toMatch(/does not run/);
    expect(rollbackBlocked(release({ state: 'failed' }), live, [])).toMatch(/never ran/);
    const deleting = release({ version: 2, migrations: { remap: [], clear: ['notes'], deleted: ['notes'] } });
    expect(rollbackBlocked(release({}), live, [deleting])).toMatch(/v2 deleted the data of "notes"/);
    expect(rollbackBlocked(release({}), live, [deleting], new Set(['title']))).toBeNull();
  });
});

describe('per-app keys', () => {
  const gatewayKey = Buffer.from('k'.repeat(64));
  it('derives a stable, different key per app', () => {
    expect(appKey(gatewayKey, 'kanban')).toBe(appKey(gatewayKey, 'kanban'));
    expect(appKey(gatewayKey, 'kanban')).not.toBe(appKey(gatewayKey, 'crm'));
    expect(appKey(gatewayKey, 'kanban')).toMatch(/^[a-f0-9]{64}$/);
  });
  it('re-signs only tokens the gateway issued for that app', async () => {
    const issue = (aud: string, key: Uint8Array = gatewayKey) => new SignJWT({ sub: 'p' }).setProtectedHeader({ alg: 'HS256' })
      .setIssuer('embody-demo').setAudience(aud).setIssuedAt().setExpirationTime('60s').sign(key);
    const resigned = await resignToken(await issue('kanban'), { issuer: 'embody-demo', gatewayKey, appName: 'kanban' });
    await expect(jwtVerify(resigned, appKeyBytes(gatewayKey, 'kanban'), { audience: 'kanban' })).resolves.toBeTruthy();
    // Kanban's key verifies nothing for CRM, and the gateway key no longer verifies the forwarded token.
    await expect(jwtVerify(resigned, appKeyBytes(gatewayKey, 'crm'))).rejects.toThrow();
    await expect(jwtVerify(resigned, gatewayKey)).rejects.toThrow();
    await expect(resignToken(await issue('crm'), { issuer: 'embody-demo', gatewayKey, appName: 'kanban' })).rejects.toThrow();
    // A token minted with an app's key (a compromised app) is not accepted for re-signing.
    await expect(resignToken(await issue('kanban', appKeyBytes(gatewayKey, 'crm')), { issuer: 'embody-demo', gatewayKey, appName: 'kanban' })).rejects.toThrow();
  });
});

describe('artifacts and paging', () => {
  it('stores by content, digests trees and sweeps unreferenced blobs', async () => {
    const dir = await temp();
    const store = fileArtifactStore(join(dir, 'blobs'));
    const a = await store.put('{"a":1}');
    const b = await store.put('{"b":2}');
    expect((await store.put('{"a":1}')).digest).toBe(a.digest);
    expect((await store.get(a.digest))!.toString()).toBe('{"a":1}');
    const old = new Date(Date.now() - 86_400_000);
    const h = b.digest.slice(7);
    await utimes(join(dir, 'blobs', 'sha256', h.slice(0, 2), h), old, old);
    expect(await store.sweep(new Set([a.digest]), 3_600_000)).toEqual([b.digest]);
    expect(await store.get(b.digest)).toBeNull();
    const tree = await treeDigest(join(dir, 'blobs'));
    expect(tree).toMatch(/^sha256:/);
    expect(await treeDigest(join(dir, 'blobs'))).toBe(tree);
  });
  it('pages and searches in memory', () => {
    const names = Array.from({ length: 120 }, (_, i) => `app-${String(i).padStart(3, '0')}`);
    const first = pageOf(names, { sortKey: n => n, limit: 50 });
    const second = pageOf(names, { sortKey: n => n, limit: 50, cursor: first.nextCursor! });
    expect(second.items[0]).toBe('app-050');
    expect(pageOf(names, { sortKey: n => n, q: '11' }).items).toEqual(['app-011', 'app-110', 'app-111', 'app-112', 'app-113', 'app-114', 'app-115', 'app-116', 'app-117', 'app-118', 'app-119']);
  });
});
