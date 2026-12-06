import { ForbiddenError, NotFoundError, UnauthenticatedError, type KernelContext } from '@embody/core';
import type { Permission } from '@embody/cloud-contracts';
import type { CatalogApp, GatewayStore, WorkspaceCredential } from '@embody/gateway';
import { can as canDo, type ArtifactStore, type ReleaseStore } from '@embody-apps/platform';

/**
 * The gateway's own data (app catalog and credentials). Handed to the control-plane plugins by
 * whoever runs this app next to the gateway; never reachable from other apps.
 */
export interface Platform {
  readonly store: GatewayStore;
  /** The gateway's release log (every app's versions, whatever deployed it). */
  readonly releases?: ReleaseStore;
  /** Content-addressed artifacts (published specs), kept by digest. */
  readonly artifacts?: ArtifactStore;
  readonly now?: () => Date;
}
export const now = (platform: Platform) => platform.now?.() ?? new Date();

/** The credential making this call, re-read from the store; the gateway forwards only its id. */
export async function caller(platform: Platform, ctx: KernelContext): Promise<WorkspaceCredential> {
  const id = ctx.principal.metadata?.['credentialId'];
  if (typeof id !== 'string') throw new UnauthenticatedError('Call this through the workspace gateway');
  const credential = (await platform.store.listCredentials(ctx.orgId)).find(c => c.id === id);
  if (!credential || credential.revoked || Date.parse(credential.expiresAt) <= now(platform).getTime()
    || credential.workspaceId !== ctx.orgId) throw new UnauthenticatedError();
  return credential;
}

/** One lookup per app (grants indexed by app id), not a scan of every grant. */
export const can = (credential: WorkspaceCredential, app: CatalogApp, permission: Permission) => canDo(credential, app, permission);

/** Apps the caller may see (not deleted, `app:read`). */
export async function visibleApps(platform: Platform, ctx: KernelContext) {
  const credential = await caller(platform, ctx);
  const snapshot = await platform.store.snapshot(credential.workspaceId);
  if (!snapshot) throw new NotFoundError('Workspace not found');
  return { credential, apps: snapshot.apps.filter(app => app.state !== 'deleted' && can(credential, app, 'app:read')) };
}

export async function findApp(platform: Platform, ctx: KernelContext, appId: string, permission: Permission) {
  const { credential, apps } = await visibleApps(platform, ctx);
  const app = apps.find(a => a.appId === appId);
  if (!app) throw new NotFoundError('App not found');
  if (!can(credential, app, permission)) throw new ForbiddenError('You do not manage this app');
  return { credential, app };
}

/** Handing out tokens is for people at a screen, never for agents acting in a chat. */
export function requireHuman(ctx: KernelContext) {
  if (ctx.principal.actorType !== 'human' || ctx.principal.delegation)
    throw new ForbiddenError('Only a person can do this, not an agent');
}
