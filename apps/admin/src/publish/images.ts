import { BadRequestError, ConflictError, NotFoundError, stableStringify, z,
  type EntityRecord, type EntityStoreAccessor, type KernelContext } from '@embody/core';
import type { CatalogApp, Registration } from '@embody/gateway';
import { appendRelease, markLive, retireAll, sha256, updateRelease, type ReleaseState } from '@embody-apps/platform';
import { can, caller, findApp, now, requireHuman, type Platform } from '../platform.js';
import { appLabels, type DeploymentProvider, type ServiceSpec } from './providers/provider.js';
import { artifactImage } from './providers/gcp.js';
import { randomId } from './model.js';

/**
 * Image releases: a code app (Kanban, CRM, …) shipped as its own container image, deployed by
 * Publish the same way as spec apps (a Cloud Run service `e-<app>-<release>` per release, min 0),
 * with Versions and rollback. Unlike spec apps, Publish doesn't make its database: the release
 * names the app's existing secrets (its runtime role's URL), and the app keeps its own data, so a
 * rollback never migrates or deletes records. The catalog id can be an existing app's
 * (`app_kanban0001`), so its credentials and grants keep working.
 *
 *   deploying (service starts and answers /health) → staged | registering (catalog switch) → live
 *
 * `activate: false` stops at `staged`: the new service runs next to the live one and nothing is
 * routed to it until `publish.activateImage` (used for a cutover with no downtime).
 */
export const IMAGE_ADVANCE = 'publish.image.advance';
export const IMAGE_STATUSES = ['deploying', 'staged', 'registering', 'live', 'failed', 'deleted'] as const;
const envName = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const secretName = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);

export const imageReleaseSchema = z.object({
  releaseId: z.string(),
  /** The version in the app's release log (continues after earlier, e.g. bundled, versions). */
  version: z.number().int().positive(),
  image: z.string().regex(artifactImage),
  env: z.record(envName, z.string().max(4000)),
  /** Environment variable → secret name in the target's secret store (never values). */
  secrets: z.record(envName, secretName),
  service: z.string(),
  state: z.enum(['deploying', 'staged', 'live', 'superseded', 'rolledBack', 'failed']),
  endpoint: z.string().nullable(),
  /** `sha256:` of the manifest the running build served when it was registered. */
  manifestHash: z.string().nullable(),
  createdAt: z.iso.datetime(),
  liveAt: z.iso.datetime().nullable(),
  publishedBy: z.string().max(120),
  changes: z.array(z.string().max(400)).max(50),
});
export const imageDeploymentSchema = z.object({
  /** Catalog app id: new, or an existing app's (adopted, its grants unchanged). */
  appId: z.string(),
  name: z.string(),
  title: z.string(),
  target: z.string(),
  status: z.enum(IMAGE_STATUSES),
  /** Whether the latest release is switched to when it is healthy (false: it waits as `staged`). */
  activate: z.boolean(),
  error: z.string().nullable(),
  requestedBy: z.string(),
  releases: z.array(imageReleaseSchema).max(50),
  history: z.array(z.object({ status: z.enum(IMAGE_STATUSES), at: z.iso.datetime(), note: z.string().optional() })).max(300),
});
export type ImageDeployment = z.output<typeof imageDeploymentSchema>;
export type ImageRelease = ImageDeployment['releases'][number];
export const imageSummary = imageDeploymentSchema.extend({ id: z.string(), liveVersion: z.number().nullable() });
export type ImageSummary = z.output<typeof imageSummary>;

export const deployImageInput = z.object({
  appId: z.string().max(64).optional().describe('Catalog app id to release a new version of (for example app_kanban0001); omit for a new app'),
  name: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/).describe('The app\'s name in the gateway (the image\'s app id), e.g. kanban'),
  title: z.string().max(120).optional(),
  target: z.string().max(80).describe('A cloud publish target (see publish.targets); image releases do not run on the local target'),
  image: z.string().regex(artifactImage).describe('The app image in Artifact Registry, by digest'),
  env: z.record(envName, z.string().max(4000)).default({}).describe('Plain settings (no secrets)'),
  secrets: z.record(envName, secretName).default({}).describe('Environment variable → existing secret name (e.g. DATABASE_URL → app_kanban0001-database-url)'),
  changes: z.array(z.string().max(400)).max(50).default([]),
  activate: z.boolean().default(true).describe('false: start the service but switch the catalog only with publish.activateImage'),
});

export interface ImageDeps {
  readonly platform: Platform | undefined;
  /** People with the operator role on Admin (throws otherwise). */
  publisher(ctx: KernelContext): Promise<{ p: Platform; credential: { id: string; principal: { actorId: string } } }>;
  provider(ctx: KernelContext, id: string): Promise<DeploymentProvider>;
  /** Whether a configured target passed its connection check (null: built-in target). */
  targetReady(ctx: KernelContext, id: string): Promise<boolean | null>;
  /** Runs a write as the publisher (entity hooks allow only that). */
  write<T>(fn: () => Promise<T>): Promise<T>;
  grantAccess(p: Platform, workspaceId: string, credentialId: string, app: CatalogApp): Promise<void>;
}

export function imageReleases(deps: ImageDeps) {
  const images = (ctx: KernelContext) => ctx.entities.image as unknown as EntityStoreAccessor<ImageDeployment>;
  const platformOf = () => {
    if (!deps.platform) throw new BadRequestError('This admin app is not connected to a workspace gateway');
    return deps.platform;
  };
  const at = () => now(platformOf()).toISOString();
  const moved = (d: ImageDeployment, status: ImageDeployment['status'], note?: string): Partial<ImageDeployment> =>
    ({ status, history: [...d.history, { status, at: at(), ...(note ? { note } : {}) }].slice(-300) });
  const live = (d: ImageDeployment) => [...d.releases].reverse().find(r => r.state === 'live');
  const spec = (d: ImageDeployment, r: ImageRelease): ServiceSpec => ({ kind: 'image', appName: d.name, name: r.service, image: r.image,
    env: r.env, secrets: Object.fromEntries(Object.entries(r.secrets).map(([k, v]) => [k, { name: v }])), labels: appLabels(d.appId) });
  const summarize = (record: EntityRecord<ImageDeployment>): ImageSummary =>
    ({ ...record.data, id: record.id, liveVersion: live(record.data)?.version ?? null });

  /** Keeps the release log (what every Versions list reads) in step with the deployment. */
  async function mirror(ws: string, id: string, d: ImageDeployment, registration?: Registration) {
    const releases = platformOf().releases;
    if (!releases) return;
    for (const r of d.releases) {
      const state: ReleaseState = d.status === 'deleted' ? 'retired' : r.state === 'live' ? 'live' : r.state === 'failed' ? 'failed'
        : r.state === 'deploying' || r.state === 'staged' ? 'deploying' : 'kept';
      if (!(await releases.get(ws, d.appId, r.releaseId)))
        await appendRelease(releases, ws, d.appId, { releaseId: r.releaseId, version: r.version, state, name: d.name, title: d.title,
          source: 'admin', artifact: { kind: 'image', digest: r.image.split('@')[1]!, runtime: r.image },
          manifestHash: r.manifestHash, runner: { provider: d.target, service: r.service },
          migrations: { remap: [], clear: [], deleted: [] }, changes: r.changes, baseReleaseId: null,
          createdBy: r.publishedBy, createdAt: r.createdAt, ref: { deploymentId: id }, registration: null }, r.createdAt);
      await updateRelease(releases, ws, d.appId, r.releaseId, current => {
        const patch: Record<string, unknown> = {};
        if (current.state !== state) patch['state'] = state;
        if ((r.liveAt ?? null) !== current.liveAt) patch['liveAt'] = r.liveAt ?? null;
        if (r.manifestHash !== current.manifestHash) patch['manifestHash'] = r.manifestHash;
        if (registration && state === 'live' && stableStringify(registration) !== stableStringify(current.registration)) patch['registration'] = registration;
        return Object.keys(patch).length ? patch : null;
      });
    }
    if (d.status === 'deleted') await retireAll(releases, ws, d.appId);
  }
  async function save(ctx: KernelContext, fn: () => Promise<EntityRecord<ImageDeployment>>, registration?: Registration) {
    const record = await deps.write(fn);
    try { await mirror(ctx.orgId, record.id, record.data, registration); }
    catch (error) { console.warn(`Release log mirror failed for ${record.data.appId}: ${(error as Error).message}`); }
    return record;
  }
  const byApp = async (ctx: KernelContext, appId: string) =>
    (await images(ctx).list({ filter: { appId }, limit: 100 })).find(r => r.data.status !== 'deleted') ?? null;

  /** People with the operator role on the app (and on Admin, for an app that isn't catalogued yet). */
  async function manager(ctx: KernelContext, appId: string) {
    requireHuman(ctx);
    const p = platformOf();
    const app = (await p.store.snapshot(ctx.orgId))?.apps.find(a => a.appId === appId && a.state !== 'deleted');
    if (app) return { p, app: (await findApp(p, ctx, appId, 'app:rollback')).app };
    await deps.publisher(ctx);
    return { p, app: null };
  }

  /** Switches the catalog to a running release and marks it live; the previous live one is stopped (kept). */
  async function register(ctx: KernelContext, record: EntityRecord<ImageDeployment>, release: ImageRelease) {
    const d = record.data;
    const p = platformOf();
    const target = await deps.provider(ctx, d.target);
    const status = await target.compute.status(release.service);
    if (status.state !== 'running') throw new Error(`v${release.version} is not running`);
    const registration = await target.compute.registration(release.service);
    if (registration.appId !== d.name) throw new Error(`The image runs "${registration.appId}", not "${d.name}"`);
    const snapshot = await p.store.snapshot(ctx.orgId);
    if (!snapshot) throw new Error('Workspace not found');
    if (snapshot.apps.some(a => a.appId !== d.appId && a.state !== 'deleted' && a.registration.appId === d.name))
      throw new Error(`Another app is already named "${d.name}"`);
    const current = snapshot.apps.find(a => a.appId === d.appId) ?? null;
    if (current?.state === 'deleted') throw new Error('This app was deleted');
    const app = await p.store.putApp({ workspaceId: ctx.orgId, appId: d.appId, registration, activeRelease: release.releaseId,
      state: current?.state === 'disabled' ? 'disabled' : 'ready' }, current?.revision ?? null);
    // Switched: nothing below may fail the release.
    const notes: string[] = [];
    if (!current) await deps.grantAccess(p, ctx.orgId, d.requestedBy, app).catch(e => notes.push(`access: ${(e as Error).message}`));
    if (p.releases) await markLive(p.releases, ctx.orgId, d.appId, release.releaseId, at(), registration).catch(() => undefined);
    for (const old of d.releases.filter(r => r.state === 'live' && r.releaseId !== release.releaseId))
      await target.compute.stop(old.service).catch(e => notes.push(`stopping v${old.version}: ${(e as Error).message}`));
    const stamp = at();
    const manifestHash = sha256(stableStringify(registration.manifest));
    const releases = d.releases.map(r => r.releaseId === release.releaseId ? { ...r, state: 'live' as const, liveAt: stamp, manifestHash }
      : r.state === 'live' ? { ...r, state: 'superseded' as const } : r);
    return save(ctx, () => images(ctx).update(record.id, { ...moved(d, 'live', notes.join('; ').slice(0, 500) || undefined),
      releases, error: null }), registration);
  }

  /** One step of an image deployment. Never throws: a failure is recorded (the live version keeps serving). */
  async function advance(ctx: KernelContext, id: string) {
    const record = await images(ctx).get(id).catch(() => null);
    if (!record || !['deploying', 'registering'].includes(record.data.status)) return;
    const d = record.data;
    const release = d.releases.at(-1)!;
    try {
      const target = await deps.provider(ctx, d.target);
      if (d.status === 'deploying') {
        const running = await target.compute.run(spec(d, release));
        if (running.state === 'starting') {
          const since = Date.parse(d.history.at(-1)?.at ?? at());
          if (now(platformOf()).getTime() - since > 15 * 60_000) throw new Error('The service did not become ready within 15 minutes');
          await ctx.events.publish(IMAGE_ADVANCE, { deploymentId: id });
          return;
        }
        if (running.state !== 'running' || !running.endpoint) throw new Error('The service did not start');
        const releases = d.releases.map(r => r.releaseId === release.releaseId
          ? { ...r, endpoint: running.endpoint!, state: d.activate ? r.state : 'staged' as const } : r);
        await save(ctx, () => images(ctx).update(id, { ...moved(d, d.activate ? 'registering' : 'staged'), releases }));
        if (d.activate) await ctx.events.publish(IMAGE_ADVANCE, { deploymentId: id });
        return;
      }
      await register(ctx, record, release);
    } catch (error) {
      const message = (error as Error).message.slice(0, 500) || 'The step failed';
      const older = live(d);
      if (older && older.releaseId !== release.releaseId)
        await deps.provider(ctx, d.target).then(t => t.compute.stop(release.service)).catch(() => undefined);
      await save(ctx, () => images(ctx).update(id, { ...moved(d, 'failed', `${d.status}: ${message}${older ? ` (v${older.version} is still live)` : ''}`),
        error: message, releases: d.releases.map(r => r.releaseId === release.releaseId ? { ...r, state: 'failed' as const } : r) }));
    }
  }

  /** Goes back to an earlier image release of the app: starts its kept service and switches to it. */
  async function rollback(ctx: KernelContext, deploymentId: string, releaseId: string) {
    const record = await images(ctx).get(deploymentId);
    const d = record.data;
    await manager(ctx, d.appId);
    const current = live(d);
    if (!['live', 'failed', 'staged'].includes(d.status) || !current) throw new BadRequestError('There is no live version to go back from');
    const back = d.releases.find(r => r.releaseId === releaseId);
    if (!back) throw new BadRequestError('Unknown release');
    if (back.version >= current.version) throw new BadRequestError(`v${back.version} isn't earlier than the live v${current.version}; release a new version instead`);
    if (!['superseded', 'rolledBack'].includes(back.state)) throw new BadRequestError(`v${back.version} never went live, so it can't be rolled back to`);
    const target = await deps.provider(ctx, d.target);
    const started = await target.compute.run(spec(d, back));
    if (started.state === 'starting') throw new ConflictError(`v${back.version} is starting; try again in a moment`);
    if (started.state !== 'running') throw new Error(`v${back.version} did not start`);
    const marked = await save(ctx, () => images(ctx).update(record.id, { releases: d.releases.map(r =>
      r.releaseId === current.releaseId ? { ...r, state: 'rolledBack' as const } : r.releaseId === back.releaseId ? { ...r, endpoint: started.endpoint ?? null } : r) }));
    // register() stops the previous live release (none is live now, so stop it here) and switches.
    await target.compute.stop(current.service).catch(() => undefined);
    const done = await register(ctx, marked, marked.data.releases.find(r => r.releaseId === back.releaseId)!);
    const note = `rolled back from version ${current.version} to version ${back.version}`;
    return summarize(await deps.write(() => images(ctx).update(done.id, { history: [...done.data.history.slice(0, -1), { ...done.data.history.at(-1)!, note }] })));
  }

  const idInput = z.object({ deploymentId: z.string().max(64) });
  const actions = {
    deployImage: {
      title: 'Release an app image',
      description: 'Release a new version of a code app from its container image (by digest), with its settings and secret references: a new Cloud Run service per release, switched to when healthy (or kept staged with activate: false). Pass appId to release a new version of an existing app (for example app_kanban0001); its grants stay. Publish makes no database for image apps: they name their own secrets. People with the operator role on the app (and on Admin for a new app) only.',
      input: deployImageInput, output: imageSummary,
      handler: async (input: z.output<typeof deployImageInput>, ctx: KernelContext) => {
        const { p, credential } = await deps.publisher(ctx);
        if ([...Object.keys(input.env), ...Object.keys(input.secrets)].some(k => k.startsWith('GATEWAY_') || k === 'EMBODY_APP_NAME'))
          throw new BadRequestError('The gateway settings (GATEWAY_*, EMBODY_APP_NAME) are set by Publish');
        const target = await deps.provider(ctx, input.target);
        if (await deps.targetReady(ctx, input.target) === false) throw new BadRequestError('Run the connection check for this target in Settings first');
        if (target.id === 'local') throw new BadRequestError('Image releases run on a cloud target');
        let appId = input.appId;
        const snapshot = await p.store.snapshot(ctx.orgId);
        if (!snapshot) throw new NotFoundError('Workspace not found');
        if (appId) {
          const { app } = await manager(ctx, appId);
          if (!app) throw new NotFoundError(`App ${appId} is not in the catalog`);
          if (app.registration.appId !== input.name) throw new BadRequestError(`App ${appId} is named "${app.registration.appId}", not "${input.name}"`);
        } else {
          if (snapshot.apps.some(a => a.registration.appId === input.name)) throw new ConflictError(`An app named "${input.name}" already exists; pass its appId to release a new version`);
          appId = randomId('app');
        }
        const existing = await byApp(ctx, appId);
        const at_ = at();
        const latest = p.releases ? await p.releases.latest(ctx.orgId, appId) : null;
        const version = Math.max(latest?.version ?? 0, ...(existing?.data.releases.map(r => r.version) ?? [0])) + 1;
        const releaseId = randomId('rel');
        const release: ImageRelease = { releaseId, version, image: input.image, env: input.env, secrets: input.secrets,
          service: `${appId}-${releaseId}`, state: 'deploying', endpoint: null, manifestHash: null, createdAt: at_, liveAt: null,
          publishedBy: credential.principal.actorId, changes: input.changes.length ? input.changes : [`Image ${input.image.split('@')[1]!.slice(0, 19)}`] };
        const title = input.title ?? (snapshot.apps.find(a => a.appId === appId)?.registration.manifest as { app?: { title?: string } } | undefined)?.app?.title ?? input.name;
        let record: EntityRecord<ImageDeployment>;
        if (existing) {
          const d = existing.data;
          if (!['live', 'failed', 'staged'].includes(d.status)) throw new ConflictError('A version of this app is being released; wait until it is live, staged or failed');
          if (d.target !== target.id) throw new ConflictError(`This app runs on ${d.target}`);
          const same = live(d);
          if (same && same.image === input.image && stableStringify(same.env) === stableStringify(input.env)
            && stableStringify(same.secrets) === stableStringify(input.secrets)) return summarize(existing);
          // A staged release that was never switched to is replaced by the new one (its service is deleted).
          const dropped = d.releases.filter(r => r.state === 'staged' || r.state === 'deploying');
          for (const r of dropped) await target.compute.delete(r.service).catch(() => undefined);
          const kept = d.releases.filter(r => !dropped.includes(r) && r.state !== 'failed');
          record = await save(ctx, () => images(ctx).update(existing.id, { ...moved(d, 'deploying', `version ${version}`), activate: input.activate,
            requestedBy: credential.id, error: null, title, releases: [...kept, release].slice(-50) }));
        } else {
          record = await save(ctx, () => images(ctx).create({ appId: appId!, name: input.name, title, target: target.id, status: 'deploying',
            activate: input.activate, error: null, requestedBy: credential.id, releases: [release], history: [{ status: 'deploying', at: at_ }] }));
        }
        await ctx.events.publish(IMAGE_ADVANCE, { deploymentId: record.id });
        return summarize(record);
      },
    },
    activateImage: {
      title: 'Switch to a staged app image', effect: 'write' as const,
      description: 'Switch the catalog to the staged release of an image app (made with publish.deployImage activate: false): the gateway routes to it from the next call, and the previous version is kept stopped for rollback. For a live app whose catalog entry points elsewhere (for example after a gateway rollback re-registered a bundled copy), it switches back to the live release. People with the operator role on the app only.',
      input: idInput, output: imageSummary,
      handler: async ({ deploymentId }: z.output<typeof idInput>, ctx: KernelContext) => {
        const record = await images(ctx).get(deploymentId);
        await manager(ctx, record.data.appId);
        const release = record.data.releases.at(-1)!;
        const current = live(record.data);
        if (record.data.status === 'live' && current) {
          // Live, and the catalog still points at it: nothing to do. Otherwise (for example the
          // gateway was rolled back to a revision that re-registered its bundled copy), switch back.
          const entry = (await platformOf().store.snapshot(ctx.orgId))?.apps.find(a => a.appId === record.data.appId);
          if (entry?.activeRelease === current.releaseId) return summarize(record);
          return summarize(await register(ctx, record, current));
        }
        if (record.data.status !== 'staged' || release.state !== 'staged') throw new ConflictError('There is no staged release to switch to');
        const registering = await deps.write(() => images(ctx).update(record.id, { ...moved(record.data, 'registering'), activate: true }));
        try { return summarize(await register(ctx, registering, release)); }
        catch (error) {
          // Not switched: the release stays staged and the live version keeps serving.
          await deps.write(() => images(ctx).update(record.id, { ...moved(registering.data, 'staged', (error as Error).message.slice(0, 300)) }));
          throw error;
        }
      },
    },
    imageStatus: {
      title: 'Show an image app\'s releases', effect: 'read' as const, idempotent: true as const,
      description: 'The image deployment of an app (by deploymentId or catalog appId): status, releases, which is live or staged, and their service endpoints.',
      input: z.object({ deploymentId: z.string().max(64).optional(), appId: z.string().max(64).optional() }), output: imageSummary.nullable(),
      handler: async ({ deploymentId, appId }: { deploymentId?: string; appId?: string }, ctx: KernelContext) => {
        const p = platformOf();
        const credential = await caller(p, ctx);
        const record = deploymentId ? await images(ctx).get(deploymentId) : appId ? await byApp(ctx, appId) : null;
        if (!record) return null;
        const app = (await p.store.snapshot(ctx.orgId))?.apps.find(a => a.appId === record.data.appId);
        if (app && app.state !== 'deleted' && !can(credential, app, 'app:read')) throw new NotFoundError('App not found');
        return summarize(record);
      },
    },
    deleteImage: {
      title: 'Delete an image app', effect: 'destructive' as const,
      description: 'Remove an image app from the workspace: its catalog entry (for good; the name can\'t be reused) and every release\'s service. Its data and secrets are not touched (Publish did not make them). Cannot be undone. People with the operator role on the app only; confirmName must be the app name.',
      input: idInput.extend({ confirmName: z.string().max(120) }), output: imageSummary,
      handler: async ({ deploymentId, confirmName }: { deploymentId: string; confirmName: string }, ctx: KernelContext) => {
        const record = await images(ctx).get(deploymentId);
        const d = record.data;
        if (d.status === 'deleted') return summarize(record);
        if (confirmName.trim() !== d.name) throw new BadRequestError(`Type ${d.name} to confirm`);
        const { p, app } = await manager(ctx, d.appId);
        if (!['live', 'failed', 'staged'].includes(d.status)) throw new ConflictError('Wait until the release is live, staged or failed');
        if (app) await p.store.putApp({ workspaceId: app.workspaceId, appId: app.appId, registration: app.registration,
          activeRelease: app.activeRelease, state: 'deleted' }, app.revision);
        const target = await deps.provider(ctx, d.target);
        for (const r of d.releases) await target.compute.delete(r.service);
        return summarize(await save(ctx, () => images(ctx).update(record.id, moved(d, 'deleted'))));
      },
    },
  };

  return {
    entity: { schema: imageDeploymentSchema, indexes: ['appId', 'status', 'name'],
      description: 'A code app released from its own container image: where it runs, its status and releases.' },
    actions, advance, rollback, byApp,
    busy: (d: ImageDeployment) => !['live', 'failed', 'staged', 'deleted'].includes(d.status),
  };
}
