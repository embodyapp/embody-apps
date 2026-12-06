import { hasPermission, type Permission } from '@embody/cloud-contracts';
import type { CatalogApp, WorkspaceCredential, WorkspaceSnapshot } from '@embody/gateway';
import { pageOf, type Page } from './paging.js';
import { rollbackBlocked, type Release, type ReleaseStore } from './releases.js';

export interface CatalogEntry {
  readonly appId: string; readonly name: string; readonly title: string | null;
  readonly state: CatalogApp['state']; readonly activeRelease: string | null; readonly revision: number;
  readonly toolCount: number; readonly viewCount: number;
  readonly live: { readonly version: number; readonly source: Release['source']; readonly liveAt: string | null; readonly createdBy: string } | null;
}
/**
 * A credential's grants by app id. Checking every app against every grant is apps × grants per
 * request (an owner of 5,000 apps holds 10,000 grants: 50M checks); the index makes it one lookup.
 */
const indexes = new WeakMap<WorkspaceCredential, Map<string, WorkspaceCredential['grants'][number][]>>();
export function grantIndex(credential: WorkspaceCredential) {
  let index = indexes.get(credential);
  if (!index) {
    index = new Map();
    for (const grant of credential.grants) {
      const list = index.get(grant.appId);
      if (list) list.push(grant); else index.set(grant.appId, [grant]);
    }
    indexes.set(credential, index);
  }
  return index;
}
export const can = (credential: WorkspaceCredential, app: CatalogApp, permission: Permission) =>
  (grantIndex(credential).get(app.appId) ?? []).some(grant => hasPermission(grant, app, permission));

const title = (app: CatalogApp) => (app.registration.manifest as { app?: { title?: string } }).app?.title ?? null;

/**
 * One page of the apps a credential may read (not deleted), by name, optionally matching `q`
 * (name or title). The live release of each app on the page is read in one query.
 */
export async function catalogPage(snapshot: WorkspaceSnapshot, credential: WorkspaceCredential, releases: ReleaseStore,
  options: { q?: string; cursor?: string; limit?: number; states?: readonly CatalogApp['state'][] } = {}): Promise<Page<CatalogEntry>> {
  const visible = snapshot.apps.filter(app => app.state !== 'deleted' && can(credential, app, 'app:read')
    && (!options.states?.length || options.states.includes(app.state)));
  const page = pageOf(visible, { sortKey: app => `${app.registration.appId}\0${app.appId}`,
    text: app => `${app.registration.appId} ${title(app) ?? ''}`, q: options.q, cursor: options.cursor, limit: options.limit });
  const live = await releases.liveOf(snapshot.workspace.id, page.items.map(app => app.appId));
  return { nextCursor: page.nextCursor, items: page.items.map(app => {
    const release = live.get(app.appId);
    return { appId: app.appId, name: app.registration.appId, title: title(app), state: app.state, activeRelease: app.activeRelease,
      revision: app.revision, toolCount: Object.keys(app.registration.manifest.actions).length,
      viewCount: Object.keys(app.registration.manifest.views ?? {}).length,
      live: release ? { version: release.version, source: release.source, liveAt: release.liveAt, createdBy: release.createdBy } : null };
  }) };
}

export type ReleaseView = Omit<Release, 'registration' | 'revision'> & {
  readonly live: boolean; readonly rollbackBlocked: string | null; readonly endpoint: string | null;
};
/** A page of an app's releases, newest first, each with why a rollback to it isn't offered (or null). */
export async function releasePage(releases: ReleaseStore, workspaceId: string, app: CatalogApp,
  options: { cursor?: string; limit?: number; fieldsOf?: (release: Release) => ReadonlySet<string> | null } = {}): Promise<Page<ReleaseView>> {
  const page = await releases.list(workspaceId, app.appId, { cursor: options.cursor, limit: options.limit });
  const live = (await releases.liveOf(workspaceId, [app.appId])).get(app.appId) ?? null;
  // Newer releases than a page's oldest are on this page or an earlier one; deletions are rare and
  // recorded on the release that made them, so read the newer ones once.
  const newer = options.cursor ? (await releases.list(workspaceId, app.appId, { limit: 100 })).items : page.items;
  return { nextCursor: page.nextCursor, items: page.items.map(release => {
    const { registration, revision: _revision, ...rest } = release;
    const blocked = app.activeRelease === release.releaseId ? 'This is the live version.'
      : rollbackBlocked(release, live, newer, options.fieldsOf?.(release) ?? null);
    return { ...rest, live: app.activeRelease === release.releaseId, rollbackBlocked: blocked, endpoint: registration?.endpoint ?? null };
  }) };
}
