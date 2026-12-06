import { BadRequestError, ConflictError, ForbiddenError, NotFoundError, definePlugin, z, type KernelContext, type Principal } from '@embody/core';
import type { ScopedGrant } from '@embody/cloud-contracts';
import { newCredential, type CatalogApp, type WorkspaceCredential } from '@embody/gateway';
import { can, caller, findApp, now, requireHuman, visibleApps, type Platform } from '../platform.js';
import { toolViewSchema, workspaceTools } from './chat.js';
import { pageOf } from '@embody-apps/platform';

/** Without a platform the app still boots (tests, GenUI tooling), but control actions refuse. */
const need = (platform: Platform | undefined): Platform => {
  if (!platform) throw new BadRequestError('This admin app is not connected to a workspace gateway');
  return platform;
};

const appSummary = z.object({
  appId: z.string(), name: z.string(), version: z.string(), title: z.string().nullable(),
  state: z.enum(['idle', 'ready', 'unavailable', 'disabled', 'deleted']), revision: z.number(),
  toolCount: z.number(), viewCount: z.number(), credentialCount: z.number(), canManage: z.boolean(),
  live: z.object({ version: z.number(), source: z.enum(['admin', 'cli', 'bundled', 'hosted']), liveAt: z.string().nullable() }).nullable()
    .describe('The live release from the release log'),
});
const listInput = z.object({
  q: z.string().max(100).optional().describe('Words in the app name or title'),
  cursor: z.string().max(400).optional(), limit: z.number().int().min(1).max(100).default(50),
});
const credentialSummary = z.object({
  id: z.string(), name: z.string(), actorType: z.enum(['human', 'agent', 'system']), role: z.string(),
  scopes: z.array(z.string()), expiresAt: z.string(), revoked: z.boolean(), revision: z.number(), isYou: z.boolean(),
});
export type AppSummary = z.output<typeof appSummary>;
export type CredentialSummary = z.output<typeof credentialSummary>;

function summarize(app: CatalogApp, credential: WorkspaceCredential, all: readonly WorkspaceCredential[]): AppSummary {
  const manifest = app.registration.manifest as { actions: object; views?: object; app?: { title?: string } };
  return {
    appId: app.appId, name: app.registration.appId, version: app.registration.version,
    title: manifest.app?.title ?? null, state: app.state, revision: app.revision,
    toolCount: Object.keys(manifest.actions).length, viewCount: Object.keys(manifest.views ?? {}).length,
    credentialCount: all.filter(c => !c.revoked && c.grants.some(g => g.appId === app.appId)).length,
    canManage: can(credential, app, 'app:disable'), live: null,
  };
}
/**
 * The view that opens an app full-page: a read with a view that needs no input, preferring the
 * app's `getWorkspace`. Null when there is none or the caller can't call the app right now.
 */
function entryView(app: CatalogApp, credential: WorkspaceCredential) {
  if (app.registration.appId === 'admin') return null; // That is the page asking.
  if ((app.state !== 'idle' && app.state !== 'ready') || !can(credential, app, 'app:call')) return null;
  const candidates = workspaceTools([app]).flatMap(({ target, name, effect, inputSchema, view }) =>
    view && effect === 'read' && !(inputSchema['required'] as string[] | undefined)?.length ? [{ target, name, view }] : []);
  const entry = candidates.find(c => c.target.endsWith('getWorkspace')) ?? candidates[0];
  return entry ? { ...entry, view: { ...entry.view, callable: [...entry.view.callable] } } : null;
}
const describeCredential = (c: WorkspaceCredential, appId: string, you: string): CredentialSummary => ({
  id: c.id, name: c.principal.actorId, actorType: c.principal.actorType,
  role: c.grants.filter(g => g.appId === appId).map(g => g.role).join(', ') || 'none',
  scopes: [...c.principal.scopes], expiresAt: c.expiresAt, revoked: c.revoked, revision: c.revision, isYou: c.id === you,
});

/** Full access to one app: its gateway scope plus every plugin namespace in its manifest. */
const defaultScopes = (app: CatalogApp) =>
  [`${app.registration.appId}:*`, ...app.registration.manifest.plugins.map(p => `${p.id}:*`)]
    .filter((scope, index, all) => all.indexOf(scope) === index);

const appInput = z.object({ appId: z.string().max(64) });
const stateInput = z.object({ appId: z.string().max(64), expectedRevision: z.number().int().positive() });
const issueInput = z.object({
  appId: z.string().max(64),
  name: z.string().regex(/^[a-zA-Z0-9._@-]{1,64}$/, 'Use letters, digits, . _ @ or -'),
  actorType: z.enum(['human', 'agent']),
  role: z.enum(['app-caller', 'operator']),
  scopes: z.array(z.string().min(1).max(128)).max(20).default([]),
  expiresInDays: z.number().int().min(1).max(365),
});
const revokeInput = z.object({ credentialId: z.string().max(64), expectedRevision: z.number().int().positive() });

export const catalogPlugin = (platform?: Platform) => definePlugin({
  id: 'catalog', version: '0.1.0',
  actions: {
    list: {
      title: 'List workspace apps', effect: 'read', idempotent: true,
      description: 'Apps in this workspace you can see, by name, 50 at a time (pass nextCursor for more), optionally matching q, with state, live version, tool and credential counts.',
      input: listInput, output: z.object({ workspaceId: z.string(), apps: z.array(appSummary), nextCursor: z.string().nullable(), total: z.number() }),
      handler: async ({ q, cursor, limit }: z.output<typeof listInput>, ctx: KernelContext) => {
        const p = need(platform);
        const { credential, apps } = await visibleApps(p, ctx);
        const text = (app: CatalogApp) => `${app.registration.appId} ${(app.registration.manifest as { app?: { title?: string } }).app?.title ?? ''}`;
        const page = pageOf(apps, { sortKey: app => `${app.registration.appId}\0${app.appId}`, text, q, cursor, limit });
        const all = await p.store.listCredentials(credential.workspaceId);
        const live = p.releases ? await p.releases.liveOf(credential.workspaceId, page.items.map(a => a.appId)) : new Map();
        const words = q?.trim().toLowerCase();
        return { workspaceId: credential.workspaceId, nextCursor: page.nextCursor,
          total: words ? apps.filter(app => text(app).toLowerCase().includes(words)).length : apps.length,
          apps: page.items.map(app => {
            const release = live.get(app.appId);
            return { ...summarize(app, credential, all), live: release ? { version: release.version, source: release.source, liveAt: release.liveAt } : null };
          }) };
      },
    },
    search: {
      title: 'Find workspace apps', effect: 'read', idempotent: true,
      description: 'Find apps by words in their name or title (up to 20). With many apps the workspace MCP endpoint lists only a directory; use this, then call the app\'s tools through its own MCP endpoint (mcp/<name>) or catalog.get for its tool list.',
      input: z.object({ q: z.string().min(1).max(100) }),
      output: z.object({ apps: z.array(z.object({ appId: z.string(), name: z.string(), title: z.string().nullable(), state: z.string(), toolCount: z.number(), mcpPath: z.string() })) }),
      handler: async ({ q }: { q: string }, ctx: KernelContext) => {
        const { apps } = await visibleApps(need(platform), ctx);
        const page = pageOf(apps, { sortKey: app => `${app.registration.appId}\0${app.appId}`,
          text: app => `${app.registration.appId} ${(app.registration.manifest as { app?: { title?: string } }).app?.title ?? ''} ${app.registration.manifest.app?.description ?? ''}`, q, limit: 20 });
        return { apps: page.items.map(app => ({ appId: app.appId, name: app.registration.appId,
          title: (app.registration.manifest as { app?: { title?: string } }).app?.title ?? null, state: app.state,
          toolCount: Object.keys(app.registration.manifest.actions).length, mcpPath: `mcp/${app.registration.appId}` })) };
      },
    },
    get: {
      title: 'Get a workspace app', effect: 'read', idempotent: true,
      description: 'One app: its state, tools, views and the view that opens it.',
      input: appInput,
      output: appSummary.extend({ tools: z.array(z.object({ name: z.string(), title: z.string().nullable(),
        description: z.string().nullable(), effect: z.string().nullable() })), views: z.array(z.string()),
        open: z.object({ target: z.string(), name: z.string(), view: toolViewSchema }).nullable() }),
      handler: async ({ appId }: z.output<typeof appInput>, ctx: KernelContext) => {
        const p = need(platform);
        const { credential, app } = await findApp(p, ctx, appId, 'app:read');
        const actions = app.registration.manifest.actions as Record<string, { title?: string; description?: string; effect?: string }>;
        return { ...summarize(app, credential, await p.store.listCredentials(credential.workspaceId)),
          tools: Object.entries(actions).map(([name, a]) => ({ name, title: a.title ?? null, description: a.description ?? null, effect: a.effect ?? null })),
          views: Object.keys(app.registration.manifest.views ?? {}), open: entryView(app, credential) };
      },
    },
  },
});

async function setState(platform: Platform, ctx: KernelContext, input: z.output<typeof stateInput>, state: 'idle' | 'disabled') {
  const { credential, app } = await findApp(platform, ctx, input.appId, 'app:disable');
  if (app.revision !== input.expectedRevision) throw new ConflictError('This app changed since you loaded it');
  if (state === 'idle' && app.activeRelease === null) throw new BadRequestError('This app has no release to enable');
  if (state === 'disabled' && app.registration.appId === 'admin') throw new ForbiddenError('The admin app cannot disable itself');
  const next = await platform.store.putApp({ workspaceId: app.workspaceId, appId: app.appId, registration: app.registration,
    activeRelease: app.activeRelease, state }, app.revision);
  return summarize(next, credential, await platform.store.listCredentials(credential.workspaceId));
}
export const lifecyclePlugin = (platform?: Platform) => definePlugin({
  id: 'lifecycle', version: '0.1.0',
  actions: {
    disable: {
      title: 'Disable an app', effect: 'destructive',
      description: 'Stop every call to an app until it is enabled again. Needs the operator role for that app.',
      input: stateInput, output: appSummary,
      handler: (input: z.output<typeof stateInput>, ctx: KernelContext) => setState(need(platform), ctx, input, 'disabled'),
    },
    enable: {
      title: 'Enable an app', effect: 'write',
      description: 'Let calls reach a disabled app again. Needs the operator role for that app.',
      input: stateInput, output: appSummary,
      handler: (input: z.output<typeof stateInput>, ctx: KernelContext) => setState(need(platform), ctx, input, 'idle'),
    },
  },
});

export const accessPlugin = (platform?: Platform) => definePlugin({
  id: 'access', version: '0.1.0',
  actions: {
    list: {
      title: 'List app credentials', effect: 'read', idempotent: true,
      description: 'Credentials that can reach an app. Needs the operator role for that app.',
      input: appInput, output: z.array(credentialSummary),
      handler: async ({ appId }: z.output<typeof appInput>, ctx: KernelContext) => {
        const p = need(platform);
        const { credential, app } = await findApp(p, ctx, appId, 'app:disable');
        return (await p.store.listCredentials(credential.workspaceId))
          .filter(c => c.grants.some(g => g.appId === app.appId))
          .map(c => describeCredential(c, app.appId, credential.id));
      },
    },
    issue: {
      title: 'Issue an app credential', effect: 'write',
      description: 'Create a credential for one app. The token is returned once. People only; agents cannot issue tokens.',
      input: issueInput, output: z.object({ token: z.string(), credential: credentialSummary }),
      handler: async (input: z.output<typeof issueInput>, ctx: KernelContext) => {
        requireHuman(ctx);
        const p = need(platform);
        const { credential: you, app } = await findApp(p, ctx, input.appId, 'app:disable');
        const principal: Principal = { orgId: app.workspaceId, actorId: input.name, actorType: input.actorType, roles: [],
          scopes: input.scopes.length ? input.scopes : defaultScopes(app) };
        const grant: ScopedGrant = { workspaceId: app.workspaceId, appId: app.appId, role: input.role };
        const issued = newCredential({ workspaceId: app.workspaceId, principal, grants: [grant],
          expiresAt: new Date(now(p).getTime() + input.expiresInDays * 86_400_000).toISOString() });
        const record = await p.store.putCredential(issued.credential, null);
        return { token: issued.token, credential: describeCredential(record, app.appId, you.id) };
      },
    },
    revoke: {
      title: 'Revoke a credential', effect: 'destructive',
      description: 'Stop a credential from working. Needs the operator role on every app it can reach. You cannot revoke your own.',
      input: revokeInput, output: credentialSummary,
      handler: async ({ credentialId, expectedRevision }: z.output<typeof revokeInput>, ctx: KernelContext) => {
        const p = need(platform);
        const { credential: you, apps } = await visibleApps(p, ctx);
        const target = (await p.store.listCredentials(you.workspaceId)).find(c => c.id === credentialId);
        if (!target) throw new NotFoundError('Credential not found');
        if (target.id === you.id) throw new ForbiddenError('You cannot revoke the credential you are using');
        const allowed = target.grants.every(g => { const app = apps.find(a => a.appId === g.appId); return !!app && can(you, app, 'app:disable'); });
        if (!allowed) throw new ForbiddenError('You do not manage every app this credential can reach');
        if (target.revision !== expectedRevision) throw new ConflictError('This credential changed since you loaded it');
        const next = await p.store.putCredential({ workspaceId: target.workspaceId, id: target.id, hash: target.hash,
          principal: target.principal, grants: target.grants, expiresAt: target.expiresAt, revoked: true }, target.revision);
        return describeCredential(next, target.grants[0]?.appId ?? '', you.id);
      },
    },
  },
});

export const workspacePlugin = (platform?: Platform) => definePlugin({
  id: 'workspace', version: '0.1.0',
  actions: {
    whoami: {
      title: 'Who am I', effect: 'read', idempotent: true,
      description: 'The workspace and credential making this call.',
      input: z.object({}),
      output: z.object({ workspaceId: z.string(), name: z.string(), actorType: z.string(), expiresAt: z.string() }),
      handler: async (_input: object, ctx: KernelContext) => {
        const you = await caller(need(platform), ctx);
        return { workspaceId: you.workspaceId, name: you.principal.actorId, actorType: you.principal.actorType, expiresAt: you.expiresAt };
      },
    },
  },
});
