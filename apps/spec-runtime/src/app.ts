import { readFileSync } from 'node:fs';
import { definePlugin, HookVetoError, z, type EntityRecord, type EntityStoreAccessor, type KernelContext } from '@embody/core';
import { defineApp } from '@embody/host';
import { mcpTargetName } from '@embody/mcp';
import { defineGenUi, defineView, withGenUi } from '@embody/genui';
import { embodyTheme } from '@embody-apps/codex-theme';
import { actionTarget, checkDraft, DraftSchema, readTool, RowSchema, type Draft, type Field, type Row } from './spec.js';
import { CONFIG_PLACEHOLDER, embedJson, type SpecViewConfig } from './view.js';

export { DraftSchema, checkDraft, type Draft } from './spec.js';
export { diffSpecs, resolveAnswers, rollbackProblems, affected, AnswersSchema, type Answers, type Decision, type SpecDiff,
  type RecordMigration, type RecordStats } from './versions.js';
export { runRecordsRequest, RecordsRequestSchema, recordsAudience, RECORDS_PATH, type RecordsRequest, type RecordsResult } from './records.js';
export const SPEC_ENV = 'EMBODY_APP_SPEC';
export const SPEC_RUNTIME_VERSION = '0.1.0';

const template = readFileSync(new URL(import.meta.url.endsWith('.ts') ? '../dist/spec-view.html' : '../spec-view.html', import.meta.url), 'utf8');

/** Reads and checks a spec: an object, a JSON string, or (when omitted) `EMBODY_APP_SPEC`. */
export function loadSpec(source: unknown = process.env[SPEC_ENV]): Draft {
  if (source === undefined || source === '') throw new Error(`Pass a spec or set ${SPEC_ENV}`);
  const parsed = DraftSchema.safeParse(typeof source === 'string' ? JSON.parse(source) : source);
  if (!parsed.success) throw new Error(`The app spec is invalid: ${parsed.error.message}`);
  const problems = [...checkDraft(parsed.data), ...runtimeProblems(parsed.data)];
  if (problems.length) throw new Error(`The app spec has problems: ${problems.join(' ')}`);
  return parsed.data;
}

const RESERVED_APPS = new Set(['admin', 'embody', 'gateway', 'kanban', 'crm']);
const segment = /^[a-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)*$/;
/** What a running app needs beyond `checkDraft`: unique, valid action names and a free app id. */
export function runtimeProblems(spec: Draft): string[] {
  const problems: string[] = [];
  if (RESERVED_APPS.has(spec.appId)) problems.push(`The app id "${spec.appId}" is taken by a built-in app.`);
  const seen = new Map<string, string>([['seed', 'the seed action']]);
  for (const button of spec.buttons) {
    const name = actionTarget(spec, button.label).slice(spec.appId.length + 1);
    if (!segment.test(name)) problems.push(`Button "${button.label}" needs a label that starts with a letter.`);
    const other = seen.get(name);
    if (other) problems.push(`Button "${button.label}" has the same action name as ${other}.`);
    seen.set(name, `button "${button.label}"`);
  }
  return problems;
}

/**
 * The stored type of one field. Every field is optional in storage, so records written by an
 * earlier version (before a field was added, or made a title) still read and update; title and
 * choice fields are required when a record is created (`requiredOnCreate`, checked in a hook).
 */
function fieldSchema(field: Field): z.ZodType {
  const base = (() => {
    switch (field.type) {
      case 'number': case 'money': return z.number();
      case 'boolean': return z.boolean();
      case 'date': return z.iso.date();
      case 'time': return z.iso.time();
      case 'dateTime': return z.iso.datetime({ local: true, offset: true });
      case 'choice': return z.enum(field.choices.map(c => c.value) as [string, ...string[]]);
      default: return z.string().max(4000);
    }
  })().describe(field.type === 'choice' ? `${field.label}: ${field.choices.map(c => `${c.value} (${c.label})`).join(', ')}` : field.label);
  // No .default(): the generated update uses partial(), which would refill defaults on every patch.
  return base.optional();
}
export const requiredOnCreate = (spec: Draft) => spec.entity.fields.filter(f => f.role === 'title' || f.type === 'choice');
/**
 * Loose, so data this version doesn't declare survives its updates: a field an edit removed (and
 * chose to keep) or a field a later version added, after a rollback. Writes can't add such keys
 * (the create and update hooks refuse them).
 */
export const entitySchema = (spec: Draft) =>
  z.looseObject(Object.fromEntries(spec.entity.fields.map(f => [f.name, fieldSchema(f)])));

/** A stored value as the renderer's text (sample rows and the view use text). */
export function toText(field: Field, value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' ? value : String(value);
}
/** A sample row's text as the stored type; undefined when it can't be read as that type. */
export function fromText(field: Field, raw: string): unknown {
  const value = raw.trim();
  switch (field.type) {
    case 'number': case 'money': {
      const number = Number(value.replace(/[$,\s]/g, ''));
      return value !== '' && Number.isFinite(number) ? number : undefined;
    }
    case 'boolean':
      return /^(true|yes|1)$/i.test(value) ? true : /^(false|no|0)$/i.test(value) ? false : undefined;
    default:
      return value === '' ? undefined : value;
  }
}

const viewProps = z.object({
  title: z.string(),
  rows: z.array(RowSchema).describe('Records as text, each with its id'),
});
export type SpecViewProps = z.output<typeof viewProps>;

/** The action names a spec app exposes; shared with whoever needs to know them before boot. */
export function specTargets(spec: Draft) {
  const plugin = spec.appId;
  const read = readTool(spec);
  return {
    plugin, read, readName: read.slice(plugin.length + 1), entity: `${spec.entity.name}Record`,
    seed: `${plugin}.seed`, buttons: spec.buttons.map(b => ({ button: b, target: actionTarget(spec, b.label) })),
  };
}

/**
 * An Embody app built from a spec at boot: one entity with generated CRUD
 * (`<app>.<entity>Record.*`), one action per button, a read action bound to a standard view
 * (`<app>.<entity>.list` or `.get`), and `seed`. Nothing is seeded unless `seed` is called.
 */
export function createSpecApp(source?: unknown, options: { version?: string } = {}) {
  const spec = loadSpec(source);
  const names = specTargets(spec);
  const fields = new Map(spec.entity.fields.map(f => [f.name, f]));
  const schema = entitySchema(spec);
  type Data = Record<string, unknown>;
  const store = (ctx: KernelContext) => ctx.entities[names.entity] as unknown as EntityStoreAccessor<Data>;
  const toRow = (record: EntityRecord<Data>): Row => {
    const row: Row = { id: record.id };
    for (const field of spec.entity.fields) {
      const text = toText(field, record.data[field.name]);
      if (text !== undefined) row[field.name] = text;
    }
    return row;
  };
  const label = (field: Field | undefined, value: string) => field?.choices.find(c => c.value === value)?.label ?? value;

  const buttonActions = Object.fromEntries(names.buttons.map(({ button, target }) => {
    const field = fields.get(button.field)!;
    const allowed = button.showWhen.map(v => label(field, v)).join(' or ');
    const input = z.object({ id: z.string().min(1).max(64).describe(`The ${spec.entity.name}'s id`) });
    return [target.slice(names.plugin.length + 1), {
      title: button.label,
      description: `${button.label}: set ${field.label.toLowerCase()} to ${label(field, button.value)}.`
        + (allowed ? ` Only when it is ${allowed}.` : ''),
      effect: button.style === 'destructive' ? 'destructive' as const : 'write' as const,
      input,
      handler: async ({ id }: z.output<typeof input>, ctx: KernelContext) => {
        const current = await store(ctx).get(id);
        const value = current.data[button.field];
        if (value === button.value) return toRow(current);
        if (button.showWhen.length && !button.showWhen.includes(String(value ?? '')))
          throw new HookVetoError(`${button.label} is only allowed when ${field.label.toLowerCase()} is ${allowed}.`);
        return toRow(await store(ctx).update(id, { [button.field]: button.value }));
      },
    }];
  }));

  const readInput = spec.view.kind === 'card'
    ? z.object({ id: z.string().max(64).optional().describe('Defaults to the most recently changed one') })
    : z.object({});
  const known = new Set(spec.entity.fields.map(f => f.name));
  const unknownKeys = (data: Record<string, unknown>) => {
    const extra = Object.keys(data).filter(k => !known.has(k));
    if (extra.length) throw new HookVetoError(`${spec.appName} has no field ${extra.map(k => `"${k}"`).join(', ')}.`);
  };
  const hookPayload = z.object({ data: z.record(z.string(), z.unknown()).optional(), patch: z.record(z.string(), z.unknown()).optional() });
  const plugin = definePlugin({
    id: names.plugin, version: SPEC_RUNTIME_VERSION,
    hooks: {
      [`${names.plugin}.${names.entity}.beforeCreate`]: (payload: unknown) => {
        const data = hookPayload.parse(payload).data ?? {};
        unknownKeys(data);
        const missing = requiredOnCreate(spec).filter(f => data[f.name] === undefined || data[f.name] === '');
        if (missing.length) throw new HookVetoError(`A new ${spec.entity.name} needs ${missing.map(f => f.label).join(', ')}.`);
      },
      [`${names.plugin}.${names.entity}.beforeUpdate`]: (payload: unknown) => unknownKeys(hookPayload.parse(payload).patch ?? {}),
    },
    entities: { [names.entity]: {
      description: `${spec.appName} records. Use ${names.read} to show them to a person.`,
      schema, indexes: spec.entity.fields.filter(f => f.type === 'choice').map(f => f.name),
    } },
    actions: {
      [names.readName]: {
        title: spec.view.title, effect: 'read', idempotent: true,
        description: spec.view.kind === 'card'
          ? `Show one ${spec.entity.name} as a card (${spec.previewPrompt}).`
          : `Show the ${spec.entity.name} list (${spec.previewPrompt}).`,
        input: readInput, output: viewProps,
        handler: async (input: { id?: string }, ctx: KernelContext): Promise<SpecViewProps> => {
          if (spec.view.kind === 'card' && input.id) return { title: spec.view.title, rows: [toRow(await store(ctx).get(input.id))] };
          // Storage sorts by data fields only, so order by record time here (at most 100 records).
          const records = [...await store(ctx).list({ limit: 100 })];
          if (spec.view.kind === 'card') {
            const latest = records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
            return { title: spec.view.title, rows: latest ? [toRow(latest)] : [] };
          }
          records.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
          return { title: spec.view.title, rows: records.map(toRow) };
        },
      },
      ...buttonActions,
      seed: {
        title: 'Add sample records', effect: 'write', idempotent: true,
        description: `Add the app's sample ${spec.entity.name} records, only when there are none yet.`,
        input: z.object({}), output: z.object({ created: z.number() }),
        handler: async (_input: object, ctx: KernelContext) => {
          if ((await store(ctx).list({ limit: 1 })).length) return { created: 0 };
          for (const sample of spec.samples) {
            const data: Data = {};
            for (const { field: name, value } of sample.values) {
              const field = fields.get(name);
              const typed = field && fromText(field, value);
              if (field && typed !== undefined) data[name] = typed;
            }
            await store(ctx).create(schema.parse(data));
          }
          return { created: spec.samples.length };
        },
      },
    },
  });

  const view: SpecViewConfig = {
    spec, readTarget: names.read,
    tools: Object.fromEntries([names.read, ...names.buttons.map(b => b.target)]
      // The gateway's MCP names: the app id as it is, then the mapped target (time-off__time_off_approve).
      .map(target => [target, mcpToolName(spec.appId, target)])),
  };
  const html = template.replace(CONFIG_PLACEHOLDER, () => embedJson(view));
  const app = defineApp({
    appId: spec.appId, version: options.version ?? SPEC_RUNTIME_VERSION, title: spec.appName.slice(0, 80),
    description: (spec.description || `${spec.appName}, made with the Embody Builder.`).slice(0, 500),
    instructions: [
      `Call ${names.read} to show ${spec.view.title.toLowerCase()} to the person; it renders a view.`,
      ...names.buttons.map(({ button, target }) => `${target} (${button.label}) takes the record id.`),
      `Create and edit records with the generated ${names.plugin}.${names.entity}.* actions.`,
    ].join(' ').slice(0, 2048),
    plugins: [plugin],
  });
  return withGenUi(app, defineGenUi({
    views: { records: defineView({
      kind: 'standard', version: SPEC_RUNTIME_VERSION, props: viewProps,
      description: `${spec.view.title}. Buttons run this app's actions on real records.`,
      callableTargets: Object.keys(view.tools), fallback: 'text',
      resource: embodyTheme.apply({ text: html }),
    }) },
    actions: { [names.read]: 'records' },
  }) as never);
}
export type SpecApp = ReturnType<typeof createSpecApp>;
/** A tool's name on the workspace gateway's MCP endpoint, which views call back through. */
export const mcpToolName = (appId: string, target: string) => `${appId}__${mcpTargetName(target)}`;
