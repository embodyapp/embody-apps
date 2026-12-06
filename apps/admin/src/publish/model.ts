import { createHash, randomBytes } from 'node:crypto';
import { stableStringify, z, type EntityStoreAccessor, type KernelContext } from '@embody/core';
import { DraftSchema, type Draft } from '../builder/spec.js';
import type { DeploymentProvider } from './providers/provider.js';
import { gcpTargetSchema, type GcpEnvironment } from './providers/gcp.js';

/**
 * Publishing's data: deployments with their releases (one per version), configured cloud
 * targets, what `publish.status` and `publish.plan` return, and the pure helpers that read a
 * deployment's release history. The actions live in `plugin.ts`.
 */
export const DEPLOYMENT_STATUSES = ['pending', 'provisioning', 'deploying', 'migrating', 'registering', 'live', 'failed', 'deleted'] as const;
export type Status = typeof DEPLOYMENT_STATUSES[number];
export const ADVANCE = 'publish.deployment.advance';

export const releaseSchema = z.object({
  releaseId: z.string(),
  version: z.number().int().positive(),
  specHash: z.string(),
  spec: DraftSchema,
  service: z.string(),
  state: z.enum(['deploying', 'live', 'superseded', 'rolledBack', 'failed']),
  endpoint: z.string().nullable(),
  createdAt: z.iso.datetime(),
  liveAt: z.iso.datetime().nullable(),
  /** Who published it (the person's actor id) and from which draft. */
  publishedBy: z.string().max(120).optional(),
  draftId: z.string().max(64).optional(),
  /** The release this version was edited from. */
  baseReleaseId: z.string().max(64).optional(),
  /** What changed since its base, in words people read. */
  changes: z.array(z.string().max(400)).max(200).optional(),
  /** Its data migration: choice remaps (before the switch) and fields whose data it deletes (after). */
  migration: z.object({
    remap: z.array(z.object({ field: z.string(), from: z.string(), to: z.string() })).max(100),
    clear: z.array(z.string()).max(100),
  }).optional(),
  /** Fields whose data this release did delete. A rollback to a version that has them is refused. */
  deleted: z.array(z.string()).max(100).optional(),
});
export const deploymentSchema = z.object({
  draftId: z.string(),
  target: z.string(),
  /** How it was deployed: the Builder (`admin`) or `publish.deploySpec` from the embody CLI (`cli`). */
  source: z.enum(['admin', 'cli']).optional(),
  /** Catalog app id, chosen when the deployment is created so every resource carries it. */
  appId: z.string(),
  /** The app's name in the gateway (the spec's app id), e.g. `bookings`. */
  name: z.string(),
  title: z.string(),
  status: z.enum(DEPLOYMENT_STATUSES),
  error: z.string().nullable(),
  /** The credential of the person who asked last; they get access to the app. */
  requestedBy: z.string(),
  database: z.object({ kind: z.string(), schema: z.string(), secret: z.string() }).nullable(),
  releases: z.array(releaseSchema).max(50),
  history: z.array(z.object({ status: z.enum(DEPLOYMENT_STATUSES), at: z.iso.datetime(), note: z.string().optional() })).max(300),
});
export type Deployment = z.output<typeof deploymentSchema>;
export type Release = Deployment['releases'][number];
export const deployments = (ctx: KernelContext) => ctx.entities.deployment as unknown as EntityStoreAccessor<Deployment>;

export const checkStep = z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() });
/** A configured cloud target. Only ids live here; credentials stay in the cloud's secret store. */
export const targetSchema = z.object({
  targetId: z.string(),
  kind: z.enum(['gcp']),
  label: z.string(),
  config: gcpTargetSchema,
  /** The last connection check, for this exact config. Publishing needs a passing one. */
  check: z.object({ ok: z.boolean(), at: z.iso.datetime(), configHash: z.string(), steps: z.array(checkStep) }).nullable(),
});
export type Target = z.output<typeof targetSchema>;
export const targets = (ctx: KernelContext) => ctx.entities.target as unknown as EntityStoreAccessor<Target>;
export const targetView = z.object({
  id: z.string(), label: z.string(), kind: z.enum(['local', 'gcp']), builtIn: z.boolean(),
  ready: z.boolean().describe('Publishing may use it: built in, or its last check passed for its current settings'),
  check: targetSchema.shape.check,
  config: gcpTargetSchema.nullable(),
});
export type TargetView = z.output<typeof targetView>;

/** Configurable target kinds this admin app can run; each needs its environment (keys, network). */
export interface PublishOptions {
  /** Built-in targets, such as `localProvider(...)`. Always ready. */
  readonly providers?: readonly DeploymentProvider[];
  /** People can add Google Cloud targets in Settings when this is set. */
  readonly gcp?: GcpEnvironment;
  /** Code apps' editing: Versions offers rollback of their kept sources. */
  readonly code?: import('../code/plugin.js').CodeEditing;
}

export const summary = z.object({
  id: z.string(), draftId: z.string(), target: z.string(), source: z.enum(['admin', 'cli']), appId: z.string(), name: z.string(), title: z.string(),
  status: z.enum(DEPLOYMENT_STATUSES), error: z.string().nullable(), running: z.boolean(),
  /** In the workspace catalog (a restarted local stack forgets apps whose services still run). */
  registered: z.boolean(),
  version: z.number().nullable(), liveVersion: z.number().nullable(), canRollback: z.boolean(),
  releases: z.array(releaseSchema.omit({ spec: true, specHash: true }).extend({
    /** Why a rollback to this release is refused, from the release history; null when it may be tried. */
    rollbackBlocked: z.string().nullable(),
  })),
  history: deploymentSchema.shape.history,
  /** The open edit draft of this app, if someone started one. */
  edit: z.object({ draftId: z.string(), baseVersion: z.number().nullable(), stale: z.boolean() }).nullable(),
});
export type DeploymentSummary = z.output<typeof summary>;

export type PublishPlan = {
  deploymentId: string; appId: string; title: string; baseVersion: number; nextVersion: number; liveVersion: number;
  stale: boolean; unchanged: boolean; records: number; safe: string[]; refused: string[];
  decisions: { kind: 'remapChoice' | 'removeField'; field: string; fieldLabel: string; value?: string; valueLabel?: string;
    options?: { value: string; label: string }[]; type?: string; records: number; required: boolean }[];
};
export type Plan = PublishPlan;
export const randomId = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex').slice(0, 12)}`;
export const specHash = (spec: Draft) => `sha256:${createHash('sha256').update(stableStringify(spec)).digest('hex')}`;
export const live = (d: Deployment) => [...d.releases].reverse().find(r => r.state === 'live');
export const byVersion = (d: Deployment) => [...d.releases].sort((a, b) => a.version - b.version);
/** The newest release older than the live one that can run again. */
export const previous = (d: Deployment) => {
  const current = live(d);
  return byVersion(d).reverse().find(r => current && r.version < current.version && ['superseded', 'rolledBack'].includes(r.state));
};
/** Why going back to `target` would lose data, from what later releases deleted. */
export function deletedSince(d: Deployment, target: Release): string | null {
  const names = new Map(target.spec.entity.fields.map(f => [f.name, f.label]));
  for (const later of byVersion(d).filter(r => r.version > target.version))
    for (const field of later.deleted ?? [])
      if (names.has(field)) return `v${later.version} deleted the data of "${names.get(field)}", which v${target.version} shows.`;
  return null;
}
/** Fields an earlier or later release had (and whose data is still kept) that `base` doesn't. */
export function retiredFields(d: Deployment, base: Release) {
  const deleted = new Set(d.releases.flatMap(r => r.deleted ?? []));
  const have = new Set(base.spec.entity.fields.map(f => f.name));
  const retired = new Map<string, Draft['entity']['fields'][number]>();
  for (const r of d.releases) if (r.state !== 'failed')
    for (const f of r.spec.entity.fields) if (!have.has(f.name) && !deleted.has(f.name)) retired.set(f.name, f);
  return [...retired.values()];
}
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
