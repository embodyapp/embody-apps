import { createHash } from 'node:crypto';
import { BadRequestError, ConflictError, ForbiddenError, definePlugin, stableStringify, z,
  type EntityRecord, type EntityStoreAccessor, type KernelContext } from '@embody/core';
import type { ScopedGrant } from '@embody/cloud-contracts';
import type { CatalogApp } from '@embody/gateway';
import { AnswersSchema, affected, diffSpecs, loadSpec, resolveAnswers, rollbackProblems, SPEC_ENV, SPEC_RUNTIME_VERSION,
  type Answers, type RecordStats } from '@embody-apps/spec-runtime';
import { can, caller, findApp, now, requireHuman, visibleApps, type Platform } from '../platform.js';
import { appendRelease, releasePage, retireAll, sha256, updateRelease, type ReleaseState, type ReleaseView } from '@embody-apps/platform';
import { rowsFromSamples } from '../builder/spec.js';
import { appLabels, type DeploymentProvider, type ServiceSpec } from './providers/provider.js';
import { gcpProvider, gcpTargetSchema } from './providers/gcp.js';
import { deny, drafts } from '../builder/store.js';
import { asPublisher, isPublisher } from './guard.js';
import { ADVANCE, checkStep, deletedSince, deploymentSchema, live, plural, previous, randomId, retiredFields, specHash, deployments, summary, targetSchema, targets, targetView,
  type Deployment, type DeploymentSummary, type Plan, type PublishOptions, type Release, type Status, type Target, type TargetView } from './model.js';
export { DEPLOYMENT_STATUSES, deploymentSchema, targetSchema, type DeploymentSummary, type PublishOptions, type PublishPlan, type TargetView } from './model.js';
import type { Draft } from '../builder/spec.js';
import { IMAGE_ADVANCE, imageReleases } from './images.js';

/**
 * Publish: a Builder draft becomes a running app. `deploy` records a deployment and queues it;
 * each step then runs from the outbox (`publish.deployment.advance`), one step per event, so a
 * crash resumes at the recorded step. Steps are idempotent against the provider:
 *   pending → provisioning (database, secrets) → deploying (service) → registering (catalog) → live
 * Any step's error ends in `failed` with the message. Only people publish, roll back or delete;
 * anyone with the publish scope (agents too) can read status.
 *
 * Versions: `edit` opens a draft on the live release; `plan` sorts its changes (safe, decisions,
 * refused; see the spec runtime's versions.ts) and counts the records each affects; `deploy`
 * publishes it as the next version only while its base is still live (compare-and-swap) and every
 * decision is answered. A new version runs `migrating` (choice remaps, one transaction) before the
 * catalog switch, and deletes field data only after it. `rollback` goes back to any earlier version
 * unless a later one deleted data it needs.
 */
const needPlatform = (platform?: Platform) => {
  if (!platform) throw new BadRequestError('This admin app is not connected to a workspace gateway');
  return platform;
};

export function publishPlugin(platform: Platform | undefined, options: PublishOptions = {}) {
  const providers = options.providers ?? [];
  const configHash = (config: unknown) => createHash('sha256').update(stableStringify(config)).digest('hex');
  const built = new Map<string, DeploymentProvider>();
  const configured = async (ctx: KernelContext, id: string) =>
    (await targets(ctx).list({ filter: { targetId: id }, limit: 1 }))[0] ?? null;
  const fromConfig = (target: Target) => {
    if (!options.gcp) throw new BadRequestError('This admin app cannot run Google Cloud targets');
    const key = `${target.targetId}:${configHash(target.config)}`;
    let found = built.get(key);
    if (!found) built.set(key, found = gcpProvider(target.config, options.gcp));
    return found;
  };
  /** A built-in target, or one configured in Settings. */
  const provider = async (ctx: KernelContext, id: string) => {
    const builtIn = providers.find(p => p.id === id);
    if (builtIn) return builtIn;
    const record = await configured(ctx, id);
    if (!record) throw new BadRequestError(`Unknown publish target "${id}"`);
    return fromConfig(record.data);
  };
  const ready = (target: Target) => !!target.check?.ok && target.check.configHash === configHash(target.config);
  const viewOf = (target: Target): TargetView => ({ id: target.targetId, label: target.label, kind: target.kind, builtIn: false,
    ready: ready(target), check: target.check, config: target.config });
  const at = () => now(needPlatform(platform)).toISOString();
  const write = <T>(fn: () => Promise<T>) => asPublisher(fn);
  const moved = (d: Deployment, status: Status, note?: string): Partial<Deployment> =>
    ({ status, history: [...d.history, { status, at: at(), ...(note ? { note } : {}) }].slice(-300) });

  /**
   * Mirrors a deployment's releases into the gateway's release log, which is what every Versions
   * list reads. Idempotent (a full sync each time), so a failed mirror is repaired by the next one.
   */
  async function mirrorDeployment(ws: string, id: string, d: Deployment) {
    const p = platform;
    if (!p?.releases) return;
    const releases = p.releases;
    const app = (await p.store.snapshot(ws))?.apps.find(a => a.appId === d.appId);
    for (const r of d.releases) {
      const state: ReleaseState = d.status === 'deleted' ? 'retired' : r.state === 'live' ? 'live' : r.state === 'failed' ? 'failed'
        : r.state === 'deploying' ? 'deploying' : 'kept';
      const registration = state === 'live' && app?.activeRelease === r.releaseId ? app.registration : undefined;
      const migrations = { remap: r.migration?.remap ?? [], clear: r.migration?.clear ?? [], deleted: r.deleted ?? [] };
      if (!(await releases.get(ws, d.appId, r.releaseId))) {
        const stored = p.artifacts ? await p.artifacts.put(stableStringify(r.spec)) : null;
        const latest = await releases.latest(ws, d.appId);
        // Admin's numbering, unless a replaced first attempt already used that number in the log.
        const taken = latest && latest.version >= r.version && (await releases.list(ws, d.appId, { limit: 100 })).items.some(x => x.version === r.version);
        await appendRelease(releases, ws, d.appId, { releaseId: r.releaseId, ...(taken ? {} : { version: r.version }), state,
          name: d.name, title: r.spec.appName, source: d.source ?? 'admin',
          artifact: { kind: 'spec', digest: r.specHash, runtime: `spec-runtime@${SPEC_RUNTIME_VERSION}`, ...(stored ? { uri: stored.uri } : {}) },
          manifestHash: registration ? sha256(stableStringify(registration.manifest)) : null,
          runner: { provider: d.target, service: r.service }, migrations, changes: r.changes ?? [],
          baseReleaseId: r.baseReleaseId ?? null, createdBy: r.publishedBy ?? 'unknown', createdAt: r.createdAt,
          ref: { deploymentId: id }, registration: registration ?? null }, r.createdAt);
      }
      await updateRelease(releases, ws, d.appId, r.releaseId, current => {
        const patch: Record<string, unknown> = {};
        if (current.state !== state) patch['state'] = state;
        if ((r.liveAt ?? null) !== current.liveAt) patch['liveAt'] = r.liveAt ?? null;
        if (registration && stableStringify(registration) !== stableStringify(current.registration)) patch['registration'] = registration;
        if (stableStringify(migrations) !== stableStringify(current.migrations)) patch['migrations'] = migrations;
        return Object.keys(patch).length ? patch : null;
      });
    }
    if (d.status === 'deleted') await retireAll(releases, ws, d.appId);
  }
  /** Writes a deployment (as the publisher) and mirrors it to the release log. */
  async function save(ctx: KernelContext, fn: () => Promise<EntityRecord<Deployment>>) {
    const record = await write(fn);
    try { await mirrorDeployment(ctx.orgId, record.id, record.data); }
    catch (error) { console.warn(`Release log mirror failed for ${record.data.appId}: ${(error as Error).message}`); }
    return record;
  }

  async function describe(ctx: KernelContext, record: EntityRecord<Deployment>): Promise<DeploymentSummary> {
    const d = record.data;
    const current = live(d);
    let running = false;
    if (current && d.status !== 'deleted')
      running = await provider(ctx, d.target).then(p => p.compute.status(current.service)).then(s => s.state === 'running', () => false);
    const open = d.status === 'deleted' ? null : await openEdit(ctx, record.id);
    const entry = platform ? (await platform.store.snapshot(ctx.orgId))?.apps.find(a => a.appId === d.appId) : undefined;
    const registered = !!entry && entry.state !== 'deleted' && entry.activeRelease === current?.releaseId;
    const baseVersion = open ? d.releases.find(r => r.releaseId === open.data.baseReleaseId)?.version ?? null : null;
    return { id: record.id, draftId: d.draftId, target: d.target, source: d.source ?? 'admin', appId: d.appId, name: d.name, title: d.title,
      status: d.status, error: d.error, running, registered, version: d.releases.at(-1)?.version ?? null,
      liveVersion: current?.version ?? null, canRollback: !!current && !!previous(d) && ['live', 'failed'].includes(d.status),
      releases: d.releases.map(r => {
        const { spec: _spec, specHash: _hash, ...rest } = r;
        return { ...rest, rollbackBlocked: current && r.version < current.version ? deletedSince(d, r) : null };
      }),
      history: d.history,
      edit: open ? { draftId: open.id, baseVersion, stale: !current || open.data.baseReleaseId !== current.releaseId } : null };
  }
  /** The open edit draft of a deployment (at most one). */
  async function openEdit(ctx: KernelContext, deploymentId: string) {
    return (await drafts(ctx).list({ filter: { appDeploymentId: deploymentId, status: 'editing' }, limit: 1 }))[0] ?? null;
  }
  /** The live release's record counts, read through its running service. */
  async function liveStats(ctx: KernelContext, d: Deployment, release: Release): Promise<RecordStats> {
    const target = await provider(ctx, d.target);
    if ((await target.compute.status(release.service)).state !== 'running')
      throw new ConflictError(`v${release.version} isn't running, so its records can't be counted. Publish it again first.`);
    const result = await target.compute.records(release.service, { kind: 'stats', workspaceId: ctx.orgId });
    if (!('stats' in result)) throw new Error('The app did not return record counts');
    return result.stats;
  }
  /** The change plan from the live release to `spec`, with the records each decision affects. */
  async function changePlan(ctx: KernelContext, d: Deployment, base: Release, spec: Draft) {
    const diff = diffSpecs(base.spec, spec, { retired: retiredFields(d, base) });
    const stats = await liveStats(ctx, d, base);
    return { diff, stats };
  }

  /** People with the operator role on the admin app may publish. */
  async function publisher(ctx: KernelContext) {
    requireHuman(ctx);
    const p = needPlatform(platform);
    const { credential, apps } = await visibleApps(p, ctx);
    const admin = apps.find(a => a.registration.appId === 'admin');
    if (!admin || !can(credential, admin, 'app:disable')) throw new ForbiddenError('Publishing needs the operator role on the admin app');
    return { p, credential, apps };
  }
  /** People with `permission` on the published app (while it is in the catalog). */
  async function manager(ctx: KernelContext, d: Deployment, permission: 'app:rollback' | 'app:delete') {
    requireHuman(ctx);
    const p = needPlatform(platform);
    const credential = await caller(p, ctx);
    const app = (await p.store.snapshot(credential.workspaceId))?.apps.find(a => a.appId === d.appId);
    if (app && app.state !== 'deleted' && !can(credential, app, permission)) throw new ForbiddenError('You do not manage this app');
    if (!app || app.state === 'deleted') await publisher(ctx); // Never registered: the publisher rules apply.
    return { p, credential, app };
  }

  const service = (d: Deployment, release: Release): ServiceSpec => ({
    name: release.service, image: `embody-apps/spec-runtime:${SPEC_RUNTIME_VERSION}`,
    env: { [SPEC_ENV]: JSON.stringify(release.spec), EMBODY_APP_VERSION: `0.${release.version}.0`,
      ...(d.database?.kind === 'postgres' ? { DATABASE_SCHEMA: d.database.schema } : {}) },
    secrets: d.database ? { DATABASE_URL: { name: d.database.secret } } : {},
    labels: appLabels(d.appId),
  });

  /** Gives the person who published the app the caller and operator roles on it, and its scope. */
  async function grantAccess(p: Platform, workspaceId: string, credentialId: string, app: CatalogApp) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const credential = (await p.store.listCredentials(workspaceId)).find(c => c.id === credentialId);
      if (!credential || credential.revoked) return;
      const grants: ScopedGrant[] = [...credential.grants];
      for (const role of ['app-caller', 'operator'] as const)
        if (!grants.some(g => g.appId === app.appId && g.role === role)) grants.push({ workspaceId, appId: app.appId, role });
      const scope = `${app.registration.appId}:*`;
      const scopes = credential.principal.scopes.includes(scope) || credential.principal.scopes.includes('*')
        ? credential.principal.scopes : [...credential.principal.scopes, scope];
      if (grants.length === credential.grants.length && scopes === credential.principal.scopes) return;
      try {
        await p.store.putCredential({ workspaceId, id: credential.id, hash: credential.hash, revoked: false,
          principal: { ...credential.principal, scopes }, grants, expiresAt: credential.expiresAt }, credential.revision);
        return;
      } catch (error) { if (!(error instanceof ConflictError) || attempt === 2) throw error; }
    }
  }

  // Code apps released from their own images (Kanban, CRM): see images.ts.
  const imageApps = imageReleases({ platform, publisher, provider, write, grantAccess,
    targetReady: async (ctx, id) => { const record = await configured(ctx, id); return record ? ready(record.data) : null; } });

  /** One step of a deployment. Never throws: a failure is recorded on the deployment. */
  async function advance(ctx: KernelContext, id: string) {
    const record = await deployments(ctx).get(id).catch(() => null);
    if (!record || !['pending', 'provisioning', 'deploying', 'migrating', 'registering'].includes(record.data.status)) return;
    const d = record.data;
    const release = d.releases.at(-1)!;
    const update = (patch: Partial<Deployment>) => save(ctx, () => deployments(ctx).update(id, patch));
    const withRelease = (patch: Partial<Release>) => d.releases.map(r => r.releaseId === release.releaseId ? { ...r, ...patch } : r);
    try {
      const target = await provider(ctx, d.target);
      switch (d.status) {
        case 'pending':
          await update(moved(d, 'provisioning'));
          break;
        case 'provisioning': {
          const db = await target.database.provision({ key: d.appId, labels: appLabels(d.appId) });
          await update({ ...moved(d, 'deploying'), database: { kind: db.kind, schema: db.schema, secret: db.connection.name } });
          break;
        }
        case 'deploying': {
          const running = await target.compute.run(service(d, release));
          if (running.state === 'starting') {
            // Cloud services take a while; stay here and look again on the next request.
            const since = Date.parse(d.history.at(-1)?.at ?? at());
            if (now(needPlatform(platform)).getTime() - since > 15 * 60_000) throw new Error('The service did not become ready within 15 minutes');
            break;
          }
          if (running.state !== 'running' || !running.endpoint) throw new Error('The service did not start');
          // Healthy: a new version with choice remaps moves its records before the catalog switch.
          const next = release.migration?.remap.length ? 'migrating' : 'registering';
          await update({ ...moved(d, next), releases: withRelease({ endpoint: running.endpoint }) });
          break;
        }
        case 'migrating': {
          const result = await target.compute.records(release.service,
            { kind: 'migrate', workspaceId: ctx.orgId, remap: release.migration?.remap ?? [], clear: [] });
          const updated = 'updated' in result ? result.updated : 0;
          await update(moved(d, 'registering', `moved ${plural(updated, 'record')} to their new values`));
          break;
        }
        case 'registering': {
          const p = needPlatform(platform);
          const status = await target.compute.status(release.service);
          if (status.state !== 'running') throw new Error('The service is not running');
          const registration = await target.compute.registration(release.service);
          const snapshot = await p.store.snapshot(ctx.orgId);
          if (!snapshot) throw new Error('Workspace not found');
          const clash = snapshot.apps.find(a => a.appId !== d.appId && a.state !== 'deleted' && a.registration.appId === d.name);
          if (clash) throw new Error(`Another app is already named "${d.name}"`);
          const current = snapshot.apps.find(a => a.appId === d.appId);
          if (current?.state === 'deleted') throw new Error('This app was deleted');
          const app = await p.store.putApp({ workspaceId: ctx.orgId, appId: d.appId, registration,
            activeRelease: release.releaseId, state: current?.state === 'disabled' ? 'disabled' : 'ready' }, current?.revision ?? null);
          // Switched: nothing below may fail the release, which is now what the workspace uses.
          const notes: string[] = [];
          await grantAccess(p, ctx.orgId, d.requestedBy, app).catch(e => notes.push(`access: ${(e as Error).message}`));
          let deleted: string[] = [];
          const migration = release.migration;
          if (migration && (migration.remap.length || migration.clear.length)) {
            // Again after the switch (records the old version wrote meanwhile), and only now delete data.
            try {
              await target.compute.records(release.service, { kind: 'migrate', workspaceId: ctx.orgId, remap: migration.remap, clear: migration.clear });
              deleted = [...migration.clear];
            } catch (error) { notes.push(`data: ${(error as Error).message}`); }
          }
          // The release it replaces stays stopped for a rollback.
          const stamp = at();
          const releases = d.releases.map(r => r.releaseId === release.releaseId ? { ...r, state: 'live' as const, liveAt: stamp, ...(deleted.length ? { deleted } : {}) }
            : r.state === 'live' ? { ...r, state: 'superseded' as const } : r);
          for (const old of d.releases.filter(r => r.state === 'live' && r.releaseId !== release.releaseId))
            await target.compute.stop(old.service).catch(e => notes.push(`stopping v${old.version}: ${(e as Error).message}`));
          await update({ ...moved(d, 'live', notes.length ? notes.join('; ').slice(0, 500) : undefined), releases, error: null });
          await write(async () => {
            // The draft this release came from (an edit draft, or the app's first draft) is done.
            const draft = await drafts(ctx).get(release.draftId ?? d.draftId).catch(() => null);
            if (draft && draft.data.status !== 'deployed') await drafts(ctx).update(draft.id, { status: 'deployed' });
          });
          return;
        }
      }
      await ctx.events.publish(ADVANCE, { deploymentId: id });
    } catch (error) {
      const message = (error as Error).message.slice(0, 500) || 'The step failed';
      const older = live(d);
      // Before the switch: the live version keeps serving; the new one's service is stopped.
      if (older && older.releaseId !== release.releaseId && ['deploying', 'migrating', 'registering'].includes(d.status))
        await provider(ctx, d.target).then(t => t.compute.stop(release.service)).catch(() => undefined);
      await update({ ...moved(d, 'failed', `${d.status}: ${message}${older ? ` (v${older.version} is still live)` : ''}`),
        error: message, releases: withRelease({ state: 'failed' }) });
    }
  }

  const find = async (ctx: KernelContext, input: { deploymentId?: string; draftId?: string; appId?: string }): Promise<EntityRecord<Deployment> | null> => {
    if (input.deploymentId) return deployments(ctx).get(input.deploymentId);
    if (input.draftId) {
      // An edit draft belongs to the deployment it edits.
      const linked = (await drafts(ctx).get(input.draftId).catch(() => null))?.data.appDeploymentId;
      if (linked) return deployments(ctx).get(linked);
    }
    const filter = input.draftId ? { draftId: input.draftId } : input.appId ? { appId: input.appId } : null;
    if (!filter) throw new BadRequestError('Pass deploymentId, draftId or appId');
    const all = await deployments(ctx).list({ filter, limit: 100 });
    return all.find(r => r.data.status !== 'deleted') ?? all.at(-1) ?? null;
  };

  const deployInput = z.object({
    draftId: z.string().max(64),
    target: z.string().max(80).default('local').describe('Where to run it; see publish.targets. An edit runs where its app runs.'),
    decisions: AnswersSchema.optional().describe('Answers to publish.plan\'s decisions, for a new version of a published app'),
  });
  const idInput = z.object({ deploymentId: z.string().max(64) });
  const rollbackInput = idInput.extend({ releaseId: z.string().max(64).optional().describe('The earlier release to go back to; defaults to the previous one') });
  const editInput = idInput.extend({ restart: z.boolean().default(false).describe('Discard an open edit draft (for example a stale one) and start again from the live version') });
  const decisionView = z.object({
    kind: z.enum(['remapChoice', 'removeField']), field: z.string(), fieldLabel: z.string(),
    value: z.string().optional(), valueLabel: z.string().optional(),
    options: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
    type: z.string().optional(),
    records: z.number().describe('Existing records it affects'),
    required: z.boolean().describe('Publishing needs an answer (a remap for a value records use)'),
  });
  const planOutput = z.object({
    deploymentId: z.string(), appId: z.string(), title: z.string(),
    baseVersion: z.number(), nextVersion: z.number(), liveVersion: z.number(),
    stale: z.boolean().describe('The live version changed since this edit started; publishing is refused'),
    unchanged: z.boolean(), records: z.number(),
    safe: z.array(z.string()), decisions: z.array(decisionView), refused: z.array(z.string()),
  });
  const statusInput = z.object({
    deploymentId: z.string().max(64).optional(), draftId: z.string().max(64).optional(),
    appId: z.string().max(64).optional().describe('Catalog app id of a published app'),
  });
  const saveTargetInput = z.object({ kind: z.literal('gcp'), config: gcpTargetSchema });
  const deleteInput = idInput.extend({ confirmName: z.string().max(120).describe('The app name, typed by the person to confirm') });
  const deploySpecInput = z.object({
    spec: z.record(z.string(), z.unknown()).describe('The app spec (the same JSON the Builder makes; see templates.list)'),
    target: z.string().max(80).default('local').describe('Where to run a new app; see publish.targets. A new version runs where the app runs.'),
    decisions: AnswersSchema.optional().describe('Answers to publish.plan\'s decisions, for a new version of an app'),
  });
  const versionsInput = z.object({ appId: z.string().max(64).describe('Catalog app id'),
    cursor: z.string().max(400).optional(), limit: z.number().int().min(1).max(100).default(20) });
  const releaseView = z.object({
    releaseId: z.string(), version: z.number(), name: z.string(), title: z.string().nullable(),
    source: z.enum(['admin', 'cli', 'bundled', 'hosted']), state: z.enum(['deploying', 'live', 'kept', 'failed', 'retired']),
    live: z.boolean(), artifact: z.object({ kind: z.string(), digest: z.string(), runtime: z.string().optional(), uri: z.string().optional() }),
    runner: z.object({ provider: z.string(), service: z.string().optional() }).nullable(),
    changes: z.array(z.string()), createdBy: z.string(), createdAt: z.string(), liveAt: z.string().nullable(),
    revisions: z.number().describe('Infrastructure instances of this release (restarts, redeploys of the same code)'),
    deleted: z.array(z.string()), endpoint: z.string().nullable(),
    rollbackBlocked: z.string().nullable().describe('Why going back to it is not offered; null when it is'),
  });
  const versionsOutput = z.object({ appId: z.string(), name: z.string(), title: z.string().nullable(), canRollback: z.boolean(),
    deploymentId: z.string().nullable(), items: z.array(releaseView), nextCursor: z.string().nullable() });

  /** Rolls a published app back to an earlier release (the previous one by default). */
  async function rollbackDeployment(ctx: KernelContext, deploymentId: string, releaseId?: string) {
    const record = await deployments(ctx).get(deploymentId);
    const d = record.data;
    const { p, app } = await manager(ctx, d, 'app:rollback');
    const current = live(d);
    if (!['live', 'failed'].includes(d.status) || !current || !app) throw new BadRequestError('There is no earlier release to go back to');
    const back = releaseId ? d.releases.find(r => r.releaseId === releaseId) : previous(d);
    if (!back) throw new BadRequestError(releaseId ? 'Unknown release' : 'There is no earlier release to go back to');
    if (back.version >= current.version) throw new BadRequestError(`v${back.version} isn't earlier than the live v${current.version}; publish a new version instead`);
    if (!['superseded', 'rolledBack'].includes(back.state)) throw new BadRequestError(`v${back.version} never went live, so it can't be rolled back to`);
    const lost = deletedSince(d, back);
    if (lost) throw new ConflictError(`Can't roll back to v${back.version}: ${lost}`);
    const unreadable = rollbackProblems(back.spec, await liveStats(ctx, d, current));
    if (unreadable.length) throw new ConflictError(`Can't roll back to v${back.version}: ${unreadable.join(' ')}`);
    const target = await provider(ctx, d.target);
    const started = await target.compute.run(service(d, back));
    if (started.state === 'starting') throw new ConflictError(`v${back.version} is starting; try again in a moment`);
    if (started.state !== 'running') throw new Error(`v${back.version} did not start`);
    await p.store.putApp({ workspaceId: app.workspaceId, appId: app.appId, registration: await target.compute.registration(back.service),
      activeRelease: back.releaseId, state: app.state }, app.revision);
    // Kept stopped (not deleted), like every older release.
    await target.compute.stop(current.service).catch(() => undefined);
    const releases = d.releases.map(r => r.releaseId === current.releaseId ? { ...r, state: 'rolledBack' as const }
      : r.releaseId === back.releaseId ? { ...r, state: 'live' as const, endpoint: started.endpoint ?? null, liveAt: at() } : r);
    return describe(ctx, await save(ctx, () => deployments(ctx).update(record.id,
      { ...moved(d, 'live', `rolled back from version ${current.version} to version ${back.version}`), releases, error: null })));
  }

  /** Publishes a draft (a first version, or an edit as the next version). `source` says who asked. */
  async function deployDraft(ctx: KernelContext, { draftId, target, decisions }: z.output<typeof deployInput>, source: 'admin' | 'cli' = 'admin') {
    const { credential, apps } = await publisher(ctx);
    const draft = await drafts(ctx).get(draftId);
    let spec: Draft;
    try { spec = loadSpec(draft.data.spec); } catch (error) { throw new BadRequestError((error as Error).message); }
    const hash = specHash(spec);
    const publishedBy = credential.principal.actorId;
    const queue = async (record: EntityRecord<Deployment>) => {
      await ctx.events.publish(ADVANCE, { deploymentId: record.id });
      return describe(ctx, record);
    };
    const release = (appId: string, version: number, extra: Partial<Release> = {}): Release => {
      const releaseId = randomId('rel');
      return { releaseId, version, specHash: hash, spec, service: `${appId}-${releaseId}`, state: 'deploying',
        endpoint: null, createdAt: at(), liveAt: null, publishedBy, draftId, ...extra };
    };
    /** The next version of a live app: checked against the live release, its decisions answered. */
    const nextVersion = async (record: EntityRecord<Deployment>, base: Release) => {
      const d = record.data;
      const { diff, stats } = await changePlan(ctx, d, base, spec);
      const { problems, migration } = resolveAnswers(diff, stats, decisions ?? { choices: [], fields: [] });
      if (problems.length) throw new BadRequestError(`Can't publish this version yet: ${problems.join(' ')}`);
      const changes = [...diff.safe,
        ...migration.remap.map(r => `Moved ${diff.decisions.find(x => x.field === r.field)?.fieldLabel ?? r.field} "${r.from}" to "${r.to}"`),
        ...diff.decisions.filter(x => x.kind === 'removeField').map(x =>
          migration.clear.includes(x.field) ? `Removed "${x.fieldLabel}" and deleted its data` : `Hid "${x.fieldLabel}" (its data is kept)`),
        ...diff.decisions.filter(x => x.kind === 'remapChoice' && !migration.remap.some(r => r.field === x.field && r.from === x.value))
          .map(x => `Removed ${x.fieldLabel} "${x.kind === 'remapChoice' ? x.valueLabel : ''}"`)];
      const version = Math.max(...d.releases.map(r => r.version)) + 1;
      const next = release(d.appId, version, { baseReleaseId: base.releaseId, changes: changes.slice(0, 200),
        ...(migration.remap.length || migration.clear.length ? { migration: { remap: [...migration.remap], clear: [...migration.clear] } } : {}) });
      const releases = [...d.releases.filter(r => r.state !== 'failed'), next];
      return queue(await save(ctx, () => deployments(ctx).update(record.id, { ...moved(d, 'pending', `version ${version}`),
        requestedBy: credential.id, error: null, title: spec.appName, releases: releases.slice(-50) })));
    };
    /** Publishing the same draft and spec again: resume a failed or stopped release, else nothing to do. */
    const again = async (record: EntityRecord<Deployment>, last: Release) => {
      const d = record.data;
      const chosen = await provider(ctx, d.target);
      if (!['live', 'failed'].includes(d.status)) return describe(ctx, record);
      if (['superseded', 'rolledBack'].includes(last.state))
        throw new ConflictError(`v${last.version} was rolled back. Edit the app to publish a new version.`);
      const running = last.state === 'live' && (await chosen.compute.status(last.service)).state === 'running';
      const all = (await needPlatform(platform).store.snapshot(credential.workspaceId))?.apps ?? apps;
      const registered = all.some(a => a.appId === d.appId && a.state !== 'deleted');
      if (running && registered) return describe(ctx, record);
      // Still running but not in the catalog (a restarted local stack keeps its catalog in
      // memory): only the registering step is needed. Failed, or no longer running: resume.
      const step = running ? 'registering' : 'pending';
      return queue(await save(ctx, () => deployments(ctx).update(record.id, { ...moved(d, step, `version ${last.version} again`),
        requestedBy: credential.id, error: null, releases: d.releases.map(r => r === last ? { ...r, state: 'deploying' as const } : r) })));
    };

    // An edit of a published app: the next version, only while its base is still live.
    if (draft.data.appDeploymentId) {
      const record = await deployments(ctx).get(draft.data.appDeploymentId);
      const d = record.data;
      if (d.status === 'deleted') throw new ConflictError('This app was deleted');
      await manager(ctx, d, 'app:rollback');
      const last = d.releases.at(-1)!;
      const current = live(d);
      if (last.draftId === draftId && last.specHash === hash
        && (['live', 'deploying'].includes(last.state) || (last.state === 'failed' && current?.releaseId === draft.data.baseReleaseId)))
        return again(record, last); // This edit, again: idempotent, or resuming its failed attempt.
      if (!['live', 'failed'].includes(d.status)) throw new ConflictError('A version of this app is being published; wait until it is live or failed');
      if (!current) throw new ConflictError('This app has no live version to edit');
      if (draft.data.baseReleaseId !== current.releaseId) {
        const base = d.releases.find(r => r.releaseId === draft.data.baseReleaseId);
        throw new ConflictError(`The app changed since you started editing: you started from v${base?.version ?? '?'}, and v${current.version} is live now. Start a new edit from v${current.version}.`);
      }
      if (current.specHash === hash) throw new BadRequestError(`Nothing changed since v${current.version}.`);
      return nextVersion(record, current);
    }

    const chosen = await provider(ctx, target);
    const setUp = await configured(ctx, target);
    if (setUp && !ready(setUp.data)) throw new BadRequestError('Run the connection check for this target in Settings first');
    const existing = (await deployments(ctx).list({ filter: { draftId }, limit: 100 })).find(r => r.data.status !== 'deleted');
    // The catalog keeps a deleted app's name for good, so names are checked against every app.
    const all = (await needPlatform(platform).store.snapshot(credential.workspaceId))?.apps ?? apps;
    const clash = all.find(a => a.registration.appId === spec.appId && a.appId !== existing?.data.appId);
    if (clash?.state === 'deleted') throw new ConflictError(`The name "${spec.appId}" belonged to an app that was deleted, and names can't be reused. Change the app id in the draft first.`);
    if (clash) throw new ConflictError(`An app named "${spec.appId}" already exists. Change the app id in the draft first.`);
    if (!existing) {
      const appId = randomId('app');
      const created = await save(ctx, () => deployments(ctx).create({ draftId, target: chosen.id, source, appId, name: spec.appId,
        title: spec.appName, status: 'pending', error: null, requestedBy: credential.id, database: null,
        releases: [release(appId, 1, { changes: ['First version'] })],
        history: [{ status: 'pending', at: at() }] }));
      return queue(created);
    }
    const d = existing.data;
    if (d.target !== chosen.id) throw new ConflictError(`This draft is published to ${d.target}; delete it there first`);
    const last = d.releases.at(-1)!;
    if (last.specHash === hash) return again(existing, last);
    if (!['live', 'failed'].includes(d.status)) throw new ConflictError('This draft is being published; wait until it is live or failed');
    const current = live(d);
    // Never went live: replace the failed first attempt.
    if (!current) return queue(await save(ctx, () => deployments(ctx).update(existing.id, { ...moved(d, 'pending', 'version 1 again'),
      requestedBy: credential.id, error: null, name: spec.appId, title: spec.appName,
      releases: [release(d.appId, 1, { changes: ['First version'] })] })));
    if (spec.appId !== d.name) throw new BadRequestError(`The app id stays "${d.name}" once published.`);
    await manager(ctx, d, 'app:rollback');
    // The same draft with a changed spec: the next version, with the same checks as an edit.
    return nextVersion(existing, current);
  }

  return definePlugin({
    id: 'publish', version: '0.1.0', dependsOn: ['drafts'],
    entities: {
      deployment: { schema: deploymentSchema, indexes: ['draftId', 'appId', 'status', 'name'],
        description: 'A published Builder draft: where it runs, its status, catalog app and releases.' },
      image: imageApps.entity,
      target: { schema: targetSchema, indexes: ['targetId'],
        description: 'A configured publish target (a Google Cloud project and region) and its last check.' },
    },
    actions: {
      ...imageApps.actions,
      targets: {
        title: 'List publish targets', effect: 'read', idempotent: true,
        description: 'Where drafts can be published: built-in ones (local) and the cloud targets set up in Settings. Only ready ones can be used.',
        input: z.object({}), output: z.object({ targets: z.array(targetView), kinds: z.array(z.enum(['gcp'])) }),
        handler: async (_input: object, ctx: KernelContext) => ({
          targets: [
            ...providers.map(p => ({ id: p.id, label: p.label, kind: 'local' as const, builtIn: true, ready: true, check: null, config: null })),
            ...(await targets(ctx).list({ limit: 50 })).map(r => viewOf(r.data)),
          ],
          kinds: options.gcp ? ['gcp' as const] : [],
        }),
      },
      saveTarget: {
        title: 'Save a publish target',
        description: 'Add or change a Google Cloud target (ids only, no secrets). It must pass publish.check before use. People with the operator role on admin only.',
        input: saveTargetInput, output: targetView,
        handler: async ({ config }: z.output<typeof saveTargetInput>, ctx: KernelContext) => {
          await publisher(ctx);
          if (!options.gcp) throw new BadRequestError('This admin app cannot run Google Cloud targets');
          const targetId = `gcp-${config.project}-${config.region}`;
          const data: Target = { targetId, kind: 'gcp', label: `Google Cloud (${config.project}, ${config.region})`, config, check: null };
          const existing = await configured(ctx, targetId);
          const saved = await write(() => existing ? targets(ctx).update(existing.id, data) : targets(ctx).create(data));
          return viewOf(saved.data);
        },
      },
      removeTarget: {
        title: 'Remove a publish target', effect: 'destructive',
        description: 'Forget a cloud target. Refused while any app published there still exists. People with the operator role on admin only.',
        input: z.object({ target: z.string().max(80) }), output: z.object({ removed: z.boolean() }),
        handler: async ({ target }: { target: string }, ctx: KernelContext) => {
          await publisher(ctx);
          const record = await configured(ctx, target);
          if (!record) return { removed: false };
          const used = (await deployments(ctx).list({ filter: { target }, limit: 100 })).filter(r => r.data.status !== 'deleted');
          if (used.length) throw new ConflictError(`Delete the apps published there first: ${used.map(r => r.data.name).join(', ')}`);
          await write(() => targets(ctx).delete(record.id));
          return { removed: true };
        },
      },
      check: {
        title: 'Check a publish target',
        description: 'Dry run of a target: credentials, image, secrets, database and a deploy dry run. A passing check makes a cloud target ready. People only.',
        input: z.object({ target: z.string().max(80) }),
        output: z.object({ ok: z.boolean(), steps: z.array(checkStep) }),
        handler: async ({ target }: { target: string }, ctx: KernelContext) => {
          await publisher(ctx);
          const result = await (await provider(ctx, target)).check();
          const steps = result.steps.map(s => ({ ...s }));
          const record = await configured(ctx, target);
          if (record) await write(() => targets(ctx).update(record.id,
            { check: { ok: result.ok, at: at(), configHash: configHash(record.data.config), steps } }));
          return { ok: result.ok, steps };
        },
      },
      deploy: {
        title: 'Publish an app draft',
        description: 'Run a draft as a real app and add it to the workspace, or publish an edit of a published app as its next version (pass the answers to publish.plan\'s decisions). People with the operator role on admin only; agents are refused. Repeating it for the same version returns the same deployment.',
        input: deployInput, output: summary,
        handler: (input: z.output<typeof deployInput>, ctx: KernelContext) => deployDraft(ctx, input),
      },
      deploySpec: {
        title: 'Deploy an app spec',
        description: 'Deploy an app from its spec without the Builder (what `embody admin deploySpec --json` runs). A new name becomes a new app on `target`; the name of an app deployed this way before becomes its next version, with the same change checks as an edit (call publish.plan with the returned draft, or pass decisions). Recorded in the release log with source "cli". People with the operator role only; agents are refused.',
        input: deploySpecInput, output: summary,
        handler: async ({ spec: raw, target, decisions }: z.output<typeof deploySpecInput>, ctx: KernelContext) => {
          await publisher(ctx);
          let spec: Draft;
          try { spec = loadSpec(raw); } catch (error) { throw new BadRequestError((error as Error).message); }
          const existing = (await deployments(ctx).list({ filter: { name: spec.appId }, limit: 100 })).find(r => r.data.status !== 'deleted');
          const stamp = new Date(Date.now()).toISOString();
          if (!existing) {
            const draft = await write(() => drafts(ctx).create({ name: spec.appName, spec, rows: rowsFromSamples(spec), savedAt: stamp,
              status: 'editing', history: [{ role: 'assistant', text: `Deployed ${spec.appName} with the embody CLI.` }] }));
            return deployDraft(ctx, { draftId: draft.id, target, decisions }, 'cli');
          }
          const d = existing.data;
          if ((d.source ?? 'admin') !== 'cli') throw new ConflictError(`"${spec.appId}" was made in the Builder; edit it there, or deploy under another name.`);
          const current = live(d);
          if (!current) return deployDraft(ctx, { draftId: d.draftId, target: d.target, decisions }, 'cli');
          if (current.specHash === specHash(spec)) return describe(ctx, existing);
          // The same spec again after it failed: resume that attempt rather than making another version.
          const last = d.releases.at(-1)!;
          if (last.state === 'failed' && last.specHash === specHash(spec) && last.draftId && last.baseReleaseId === current.releaseId)
            return deployDraft(ctx, { draftId: last.draftId, target: d.target, decisions }, 'cli');
          // The next version: an edit draft on the live release, checked like a Builder edit.
          const open = await openEdit(ctx, existing.id);
          if (open) await write(() => drafts(ctx).update(open.id, { status: 'discarded' }));
          const draft = await write(() => drafts(ctx).create({ name: spec.appName, spec, rows: rowsFromSamples(spec), savedAt: stamp,
            status: 'editing', appDeploymentId: existing.id, baseReleaseId: current.releaseId,
            history: [{ role: 'assistant', text: `v${current.version + 1} deployed with the embody CLI.` }] }));
          return deployDraft(ctx, { draftId: draft.id, target: d.target, decisions }, 'cli');
        },
      },
      versions: {
        title: 'List an app\'s versions', effect: 'read', idempotent: true,
        description: 'Every release of any app in the workspace (Builder, CLI, bundled or hosted), newest first, from the gateway\'s release log: who made it, when, what changed, which is live, and why going back to it is or is not possible. Paged with cursor.',
        input: versionsInput, output: versionsOutput,
        handler: async ({ appId, cursor, limit }: z.output<typeof versionsInput>, ctx: KernelContext) => {
          const p = needPlatform(platform);
          if (!p.releases) throw new BadRequestError('This gateway keeps no release log');
          const { credential, app } = await findApp(p, ctx, appId, 'app:read');
          const record = (await deployments(ctx).list({ filter: { appId }, limit: 100 })).find(r => r.data.status !== 'deleted') ?? null;
          const image = record ? null : await imageApps.byApp(ctx, appId);
          // Apps published before the release log existed: copy their history in once.
          if (record && !(await p.releases.latest(credential.workspaceId, appId))) await mirrorDeployment(credential.workspaceId, record.id, record.data);
          const specs = new Map(record?.data.releases.map(r => [r.releaseId, r.spec]) ?? []);
          const page = await releasePage(p.releases, credential.workspaceId, app, { cursor, limit,
            fieldsOf: release => { const spec = specs.get(release.releaseId); return spec ? new Set(spec.entity.fields.map(f => f.name)) : null; } });
          const busy = (record && !['live', 'failed'].includes(record.data.status)) || (image && imageApps.busy(image.data))
            ? 'A version of this app is being published.' : null;
          // Code apps edited here keep each version's source, so those versions can come back.
          const codeApp = options.code?.enabled(app.registration.appId) ?? false;
          const liveVersion = page.items.find(r => r.live)?.version ?? null;
          const codeBlocked = (r: ReleaseView) => r.live ? 'This is the live version.'
            : !r.ref.source ? 'Its source was not kept (it was built before code editing).'
            : r.state === 'failed' ? 'It failed and never ran.'
            : liveVersion !== null && r.version > liveVersion ? `v${r.version} is newer than the live v${liveVersion}; publish a new version instead.` : null;
          const canRollback = can(credential, app, 'app:rollback') && ctx.principal.actorType === 'human' && !ctx.principal.delegation;
          const view = (r: ReleaseView) => {
            const admin = record?.data.releases.find(x => x.releaseId === r.releaseId);
            // Admin's own checks name the field and the exact version that deleted it.
            const lost = admin && record && r.rollbackBlocked === null ? deletedSince(record.data, admin) : null;
            return { releaseId: r.releaseId, version: r.version, name: r.name, title: r.title, source: r.source, state: r.state, live: r.live,
              artifact: r.artifact, runner: r.runner, changes: [...r.changes], createdBy: r.createdBy, createdAt: r.createdAt, liveAt: r.liveAt,
              revisions: r.revisions.length, deleted: [...r.migrations.deleted], endpoint: r.endpoint,
              rollbackBlocked: codeApp && (r.source === 'bundled') ? codeBlocked(r)
                : r.rollbackBlocked ?? lost ?? (r.ref.deploymentId && !record && !image ? 'Its deployment record is gone.' : null) ?? busy };
          };
          return { appId, name: app.registration.appId, title: (app.registration.manifest as { app?: { title?: string } }).app?.title ?? null,
            canRollback, deploymentId: record?.id ?? image?.id ?? null, items: page.items.map(view), nextCursor: page.nextCursor };
        },
      },
      rollbackTo: {
        title: 'Roll back any app', effect: 'destructive',
        description: 'Go back to an earlier release of any app, by its release id from publish.versions. Apps the gateway runs (Builder and CLI apps) start the kept release again and switch to it, with the same data checks as publish.rollback; image apps (Kanban, CRM) start the kept release\'s service and switch to it (their data is theirs, so nothing is migrated); bundled apps are refused with the reason (they roll back with the gateway). People with the operator role on the app only.',
        input: z.object({ appId: z.string().max(64), releaseId: z.string().max(64) }),
        output: summary.nullable().describe('The deployment after the rollback; null for a code app (an image app switches at once; a bundled one restarts its gateway)'),
        handler: async ({ appId, releaseId }: { appId: string; releaseId: string }, ctx: KernelContext) => {
          requireHuman(ctx);
          const p = needPlatform(platform);
          if (!p.releases) throw new BadRequestError('This gateway keeps no release log');
          const { credential, app } = await findApp(p, ctx, appId, 'app:rollback');
          const release = await p.releases.get(credential.workspaceId, appId, releaseId);
          if (!release) throw new BadRequestError('Unknown release');
          if (release.artifact.kind === 'image' && release.ref.deploymentId) {
            await imageApps.rollback(ctx, release.ref.deploymentId, releaseId);
            return null; // The gateway routes to that version from the next call.
          }
          if (release.ref.deploymentId) return rollbackDeployment(ctx, release.ref.deploymentId, releaseId);
          if (release.source === 'bundled' && release.ref.source && options.code?.enabled(app.registration.appId)) {
            const live = (await p.releases.liveOf(credential.workspaceId, [appId])).get(appId);
            if (live && release.version > live.version) throw new ConflictError(`v${release.version} is newer than the live v${live.version}; publish a new version instead`);
            await options.code.restore(ctx, appId, release.ref.source, release.version);
            return null; // The gateway restarts with that version; the page reloads when it is back.
          }
          const page = await releasePage(p.releases, credential.workspaceId, app, { limit: 100 });
          const reason = page.items.find(r => r.releaseId === releaseId)?.rollbackBlocked ?? 'The gateway can\'t start this release again.';
          throw new ConflictError(`Can't roll back to v${release.version}: ${reason}`);
        },
      },
      plan: {
        title: 'Plan a new version', effect: 'read', idempotent: true,
        description: 'For an edit of a published app: what changes since the live version (safe changes, decisions to make, refused changes) and how many existing records each decision affects, counted through the live app.',
        input: z.object({ draftId: z.string().max(64) }), output: planOutput.nullable(),
        handler: async ({ draftId }: { draftId: string }, ctx: KernelContext): Promise<Plan | null> => {
          const draft = await drafts(ctx).get(draftId);
          const record = await find(ctx, { draftId });
          if (!record || record.data.status === 'deleted') return null;
          const d = record.data;
          const { credential } = await visibleApps(needPlatform(platform), ctx);
          const app = (await needPlatform(platform).store.snapshot(credential.workspaceId))?.apps.find(a => a.appId === d.appId);
          if (app && !can(credential, app, 'app:read')) throw new ForbiddenError('You cannot see this app');
          const current = live(d);
          if (!current) return null;
          const base = d.releases.find(r => r.releaseId === (draft.data.baseReleaseId ?? current.releaseId)) ?? current;
          let spec: Draft;
          try { spec = loadSpec(draft.data.spec); } catch (error) { throw new BadRequestError((error as Error).message); }
          const { diff, stats } = await changePlan(ctx, d, current, spec);
          return {
            deploymentId: record.id, appId: d.appId, title: d.title,
            baseVersion: base.version, liveVersion: current.version,
            nextVersion: Math.max(...d.releases.map(r => r.version)) + 1,
            stale: !!draft.data.appDeploymentId && draft.data.baseReleaseId !== current.releaseId,
            unchanged: current.specHash === specHash(spec), records: stats.total,
            safe: [...diff.safe], refused: [...diff.refused],
            decisions: diff.decisions.map(x => {
              const records = affected(stats, x);
              return { ...x, options: x.kind === 'remapChoice' ? [...x.options] : undefined, records,
                required: x.kind === 'remapChoice' && records > 0 };
            }),
          };
        },
      },
      edit: {
        title: 'Edit a published app',
        description: 'Open the Builder on a published app: returns its open edit draft, or makes one from the live version. One open edit per app. People with the operator role on the app only; agents are refused.',
        input: editInput, output: z.object({ draftId: z.string(), baseVersion: z.number(), created: z.boolean() }),
        handler: async ({ deploymentId, restart }: z.output<typeof editInput>, ctx: KernelContext) => {
          const record = await deployments(ctx).get(deploymentId);
          const d = record.data;
          await publisher(ctx);
          await manager(ctx, d, 'app:rollback');
          const current = live(d);
          if (d.status === 'deleted' || !current) throw new ConflictError('Only an app with a live version can be edited');
          const open = await openEdit(ctx, record.id);
          if (open && !restart) {
            const base = d.releases.find(r => r.releaseId === open.data.baseReleaseId);
            return { draftId: open.id, baseVersion: base?.version ?? current.version, created: false };
          }
          if (open) await write(() => drafts(ctx).update(open.id, { status: 'discarded' }));
          const spec = current.spec;
          const latest = (await drafts(ctx).list({ sort: { field: 'savedAt', direction: 'desc' }, limit: 1 }))[0]?.data.savedAt;
          const savedAt = new Date(Math.max(Date.now(), latest ? Date.parse(latest) + 1 : 0)).toISOString();
          const created = await write(() => drafts(ctx).create({ name: spec.appName, spec, rows: rowsFromSamples(spec), savedAt,
            status: 'editing', appDeploymentId: record.id, baseReleaseId: current.releaseId,
            history: [{ role: 'assistant', text: `Editing ${spec.appName} v${current.version}. Describe what to change; existing records are kept.` }] }));
          return { draftId: created.id, baseVersion: current.version, created: true };
        },
      },
      status: {
        title: 'Publish status', effect: 'read', idempotent: true,
        description: 'Where a published draft or app is in publishing, and its releases. Null when it was never published.',
        input: statusInput, output: summary.nullable(),
        handler: async (input: z.output<typeof statusInput>, ctx: KernelContext) => {
          const found = await find(ctx, input);
          return found ? describe(ctx, found) : null;
        },
      },
      list: {
        title: 'List published apps', effect: 'read', idempotent: true,
        description: 'Every deployment of a Builder draft, newest first.',
        input: z.object({}), output: z.array(summary),
        handler: async (_input: object, ctx: KernelContext) => {
          const all = await deployments(ctx).list({ limit: 100 });
          const sorted = [...all].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
          return Promise.all(sorted.map(r => describe(ctx, r)));
        },
      },
      rollback: {
        title: 'Roll back a published app', effect: 'destructive',
        description: 'Go back to an earlier version (the previous one unless releaseId is given). Refused when a later version deleted data it needs, or records hold values it does not list. People with the operator role on the app only.',
        input: rollbackInput, output: summary,
        handler: ({ deploymentId, releaseId }: z.output<typeof rollbackInput>, ctx: KernelContext) => rollbackDeployment(ctx, deploymentId, releaseId),
      },
      resume: {
        title: 'Start a published app again', effect: 'write',
        description: 'Run the live version of a published app that is no longer running (for example after the local stack restarted) and put it back in the catalog. Its records are kept. People with the operator role on the app only.',
        input: idInput, output: summary,
        handler: async ({ deploymentId }: z.output<typeof idInput>, ctx: KernelContext) => {
          const record = await deployments(ctx).get(deploymentId);
          const d = record.data;
          const { p, credential } = await manager(ctx, d, 'app:rollback');
          const current = live(d);
          if (d.status === 'deleted' || !current) throw new BadRequestError('This app has no live version to start');
          if (!['live', 'failed'].includes(d.status)) throw new ConflictError('A version of this app is being published; wait until it is live or failed');
          const target = await provider(ctx, d.target);
          // Idempotent: the database step finds the app's data (and secrets a restart lost) again.
          const db = await target.database.provision({ key: d.appId, labels: appLabels(d.appId) });
          const withDb: Deployment = { ...d, database: { kind: db.kind, schema: db.schema, secret: db.connection.name } };
          const started = await target.compute.run(service(withDb, current));
          if (started.state === 'starting') throw new ConflictError(`v${current.version} is starting; try again in a moment`);
          if (started.state !== 'running') throw new Error(`v${current.version} did not start`);
          const snapshot = await p.store.snapshot(ctx.orgId);
          const existing = snapshot?.apps.find(a => a.appId === d.appId);
          if (existing?.state === 'deleted') throw new ConflictError('This app was deleted');
          const app = await p.store.putApp({ workspaceId: ctx.orgId, appId: d.appId, registration: await target.compute.registration(current.service),
            activeRelease: current.releaseId, state: existing?.state === 'disabled' ? 'disabled' : 'ready' }, existing?.revision ?? null);
          await grantAccess(p, ctx.orgId, credential.id, app);
          return describe(ctx, await save(ctx, () => deployments(ctx).update(record.id, { ...moved(d, 'live', `started version ${current.version} again`),
            database: withDb.database, releases: d.releases.map(r => r.releaseId === current.releaseId ? { ...r, endpoint: started.endpoint ?? null } : r),
            error: null })));
        },
      },
      delete: {
        title: 'Delete a published app', effect: 'destructive',
        description: 'Remove a published app: its services, data and catalog entry. Cannot be undone. People with the operator role on the app only; confirmName must be the app name.',
        input: deleteInput, output: summary,
        handler: async ({ deploymentId, confirmName }: z.output<typeof deleteInput>, ctx: KernelContext) => {
          const record = await deployments(ctx).get(deploymentId);
          const d = record.data;
          if (d.status === 'deleted') return describe(ctx, record);
          if (confirmName.trim() !== d.name && confirmName.trim() !== d.title) throw new BadRequestError(`Type ${d.name} to confirm`);
          const { p, app } = await manager(ctx, d, 'app:delete');
          if (!['live', 'failed'].includes(d.status)) throw new ConflictError('Wait until publishing is live or failed');
          // Catalog first, so nothing is routed to the app while its parts go away.
          if (app && app.state !== 'deleted')
            await p.store.putApp({ workspaceId: app.workspaceId, appId: app.appId, registration: app.registration,
              activeRelease: app.activeRelease, state: 'deleted' }, app.revision);
          const target = await provider(ctx, d.target);
          // Every service of this app: its releases, and older attempts only the release log still
          // knows (a failed version is dropped from the deployment when the next one starts).
          const services = new Set(d.releases.map(r => r.service));
          if (p.releases) {
            let cursor: string | undefined;
            do {
              const page = await p.releases.list(ctx.orgId, d.appId, { cursor, limit: 100 });
              for (const r of page.items) if (r.ref.deploymentId === record.id && r.runner?.service && r.runner.provider === d.target) services.add(r.runner.service);
              cursor = page.nextCursor ?? undefined;
            } while (cursor);
          }
          for (const service of services) await target.compute.delete(service);
          if (d.database) await target.database.drop(d.appId);
          const deleted = await save(ctx, () => deployments(ctx).update(record.id, { ...moved(d, 'deleted'), database: null }));
          await write(async () => {
            const draft = await drafts(ctx).get(d.draftId).catch(() => null);
            if (draft?.data.status === 'deployed') await drafts(ctx).update(draft.id, { status: 'editing' });
          });
          return describe(ctx, deleted);
        },
      },
    },
    events: {
      [IMAGE_ADVANCE]: async (event, ctx) => {
        const { deploymentId } = z.object({ deploymentId: z.string() }).parse(event.payload);
        await imageApps.advance(ctx, deploymentId);
      },
      [ADVANCE]: async (event, ctx) => {
        const { deploymentId } = z.object({ deploymentId: z.string() }).parse(event.payload);
        await advance(ctx, deploymentId);
      },
    },
    hooks: {
      'publish.deployment.beforeCreate': () => { if (!isPublisher()) deny('Deployments are made by publish.deploy.'); },
      'publish.deployment.beforeUpdate': () => { if (!isPublisher()) deny('Deployments change only through publish actions.'); },
      'publish.deployment.beforeDelete': () => { deny('Deployments are kept as history; use publish.delete.'); },
      'publish.image.beforeCreate': () => { if (!isPublisher()) deny('Image apps are released with publish.deployImage.'); },
      'publish.image.beforeUpdate': () => { if (!isPublisher()) deny('Image apps change only through publish actions.'); },
      'publish.image.beforeDelete': () => { deny('Image deployments are kept as history; use publish.deleteImage.'); },
      'publish.target.beforeCreate': () => { if (!isPublisher()) deny('Targets are added with publish.saveTarget.'); },
      'publish.target.beforeUpdate': () => { if (!isPublisher()) deny('Targets change only through publish actions.'); },
      'publish.target.beforeDelete': () => { if (!isPublisher()) deny('Targets are removed with publish.removeTarget.'); },
    },
  });
}
