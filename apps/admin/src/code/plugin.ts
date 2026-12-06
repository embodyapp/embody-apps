import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { BadRequestError, ConflictError, definePlugin, stableStringify, z,
  type EntityRecord, type EntityStoreAccessor, type KernelContext } from '@embody/core';
import type { ArtifactStore } from '@embody-apps/platform';
import { findApp, now, requireHuman, type Platform } from '../platform.js';
import { deny } from '../builder/store.js';
import { claudeAgent, packageBuild, packageChecks, type Check, type CodeAgent, type CodeApp } from './agent.js';
import { compareSource, readSource, writeSource, type SourceFiles } from './source.js';

/**
 * Editing code apps (Kanban, CRM, Admin: TypeScript, not Builder specs) from Admin.
 *
 *   describe a change ─▶ the coding agent changes the app's folder ─▶ its typecheck and tests run
 *   ─▶ you read what changed ─▶ Publish vN+1: build, keep the source, restart the gateway
 *
 * The gateway records the new build as the app's next release at boot (release log, source
 * `bundled`), with who asked and what for; the source of every published version is kept by
 * digest, so `restore` (Versions → Roll back) can bring an earlier version back. Only people with
 * the operator role on the app may edit; agents are refused. Local stack only: Admin must run
 * next to the app's source and be able to restart the gateway.
 */
export interface CodeOptions {
  /** The workspace root (where `pnpm --filter` runs). */
  readonly root: string;
  readonly apps: readonly CodeApp[];
  /** Keeps base and published sources by digest. */
  readonly artifacts: ArtifactStore;
  /** Where the next boot reads who published which app and why (JSON, one entry per app). */
  readonly notesFile: string;
  /** Restarts the gateway with the new builds (the local stack's supervisor starts it again). */
  readonly restart: () => void;
  readonly agent?: CodeAgent;
  readonly checks?: (app: CodeApp) => Promise<Check[]>;
  readonly build?: (app: CodeApp) => Promise<void>;
}
export interface ReleaseNote { createdBy: string; changes: string[]; source: string }

const EDIT_STATUSES = ['working', 'ready', 'failed', 'publishing', 'published', 'discarded'] as const;
export const codeEditSchema = z.object({
  appId: z.string(), name: z.string(), status: z.enum(EDIT_STATUSES),
  requestedBy: z.string(), baseSource: z.string(), source: z.string().nullable(), sessionId: z.string().nullable(),
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(8000), at: z.string() })).max(200),
  changes: z.array(z.object({ path: z.string(), change: z.enum(['added', 'modified', 'deleted']) })).max(2000),
  diff: z.string().max(250_000),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), output: z.string().max(5000) })).max(10),
  error: z.string().nullable(),
});
type CodeEdit = z.output<typeof codeEditSchema>;
const edits = (ctx: KernelContext) => ctx.entities.codeEdit as unknown as EntityStoreAccessor<CodeEdit>;
const OPEN = ['working', 'ready', 'failed', 'publishing'] as const;

const writing = new AsyncLocalStorage<true>();
const write = <T>(fn: () => Promise<T>) => writing.run(true, fn);

const editView = z.object({
  id: z.string(), appId: z.string(), name: z.string(), status: z.enum(EDIT_STATUSES), requestedBy: z.string(),
  messages: codeEditSchema.shape.messages, changes: codeEditSchema.shape.changes, diff: z.string(), checks: codeEditSchema.shape.checks,
  error: z.string().nullable(), canPublish: z.boolean().describe('Ready, something changed, and every check passed'),
});
const view = (record: EntityRecord<CodeEdit>) => {
  const e = record.data;
  return { id: record.id, appId: e.appId, name: e.name, status: e.status, requestedBy: e.requestedBy, messages: e.messages,
    changes: e.changes, diff: e.diff, checks: e.checks, error: e.error,
    canPublish: e.status === 'ready' && e.changes.length > 0 && e.checks.length > 0 && e.checks.every(c => c.ok) };
};

/** Reads and writes the notes the next boot turns into release changes. */
export async function readNotes(file: string): Promise<Record<string, ReleaseNote>> {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return {}; }
}
async function addNote(file: string, name: string, note: ReleaseNote) {
  const notes = await readNotes(file);
  notes[name] = note;
  await writeFile(`${file}.tmp`, JSON.stringify(notes, null, 2), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

export function codePlugin(platform: Platform | undefined, options: CodeOptions | undefined) {
  const agent = options?.agent ?? claudeAgent();
  const checks = options && (options.checks ?? packageChecks(options.root));
  const build = options && (options.build ?? packageBuild(options.root));
  /** Edits being worked on in this process: the agent and checks run past the request. */
  const jobs = new Map<string, { done: boolean; result?: { sessionId: string | null; reply: string; source: string; changes: CodeEdit['changes']; diff: string; checks: Check[] }; error?: string }>();
  let busyApp: string | null = null;

  const need = () => {
    if (!platform || !options) throw new BadRequestError('Code apps can be edited only on the local stack, where Admin runs next to their source');
    return { p: platform, o: options };
  };
  const codeApp = (name: string) => options?.apps.find(a => a.name === name) ?? null;
  const at = () => now(need().p).toISOString();
  const save = async (source: SourceFiles) => (await need().o.artifacts.put(stableStringify(source))).digest;
  const load = async (digest: string) => {
    const bytes = await need().o.artifacts.get(digest);
    if (!bytes) throw new ConflictError('That version\'s source is no longer kept');
    return JSON.parse(bytes.toString('utf8')) as SourceFiles;
  };
  /** A person with the operator role on the app, and the app's folder. */
  async function editor(ctx: KernelContext, appId: string) {
    requireHuman(ctx);
    const { p } = need();
    const { credential, app } = await findApp(p, ctx, appId, 'app:disable');
    const target = codeApp(app.registration.appId);
    if (!target) throw new BadRequestError(`${app.registration.appId} is not a code app this Admin can edit`);
    return { credential, app, target };
  }

  function startJob(id: string, target: CodeApp, request: string, sessionId: string | null, baseSource: string) {
    const job: { done: boolean; result?: NonNullable<ReturnType<typeof jobs.get>>['result']; error?: string } = { done: false };
    jobs.set(id, job);
    busyApp = target.name;
    void (async () => {
      try {
        const answer = await agent({ app: target, request, sessionId });
        const after = await readSource(target.dir);
        const { changes, diff } = await compareSource(await load(baseSource), after);
        const ran = changes.length ? await checks!(target) : [];
        job.result = { ...answer, source: await save(after), changes, diff, checks: ran };
      } catch (error) { job.error = (error as Error).message.slice(0, 2000); }
      finally { job.done = true; busyApp = null; }
    })();
  }
  /** Brings a finished job into the record (status reads drive this, like the outbox). */
  async function settle(ctx: KernelContext, record: EntityRecord<CodeEdit>) {
    const job = jobs.get(record.id);
    if (record.data.status !== 'working') return record;
    if (!job) return write(() => edits(ctx).update(record.id, { status: 'failed', error: 'The coding agent stopped when Admin restarted. Send the request again.' }));
    if (!job.done) return record;
    jobs.delete(record.id);
    if (job.error) return write(() => edits(ctx).update(record.id, { status: 'failed', error: job.error!,
      messages: [...record.data.messages, { role: 'assistant' as const, text: job.error!.slice(0, 8000), at: at() }].slice(-200) }));
    const r = job.result!;
    return write(() => edits(ctx).update(record.id, { status: 'ready', error: null, sessionId: r.sessionId, source: r.source,
      changes: r.changes.slice(0, 2000), diff: r.diff.slice(0, 250_000), checks: r.checks.map(c => ({ ...c, output: c.output.slice(-5000) })),
      messages: [...record.data.messages, { role: 'assistant' as const, text: (r.changes.length ? r.reply : `${r.reply}\n\nNo files changed.`).slice(0, 8000), at: at() }].slice(-200) }));
  }
  const openEdit = async (ctx: KernelContext, appId: string) =>
    (await edits(ctx).list({ filter: { appId }, limit: 100 })).filter(r => (OPEN as readonly string[]).includes(r.data.status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;

  /**
   * Puts an earlier published version back: its kept source, built, then a gateway restart. The
   * build of that source is the release it was, so the boot switches back to it (a new release
   * only if the build differs). Used by Versions → Roll back for code apps.
   */
  async function restore(ctx: KernelContext, appId: string, source: string, version: number) {
    const { credential, target } = await editor(ctx, appId);
    if (busyApp) throw new ConflictError(`${busyApp} is being edited; wait until that finishes`);
    const open = await openEdit(ctx, appId);
    if (open) throw new ConflictError('Publish or discard the open edit of this app first');
    const { o } = need();
    const current = await readSource(target.dir);
    try {
      await writeSource(target.dir, await load(source));
      await build!(target);
    } catch (error) {
      await writeSource(target.dir, current).catch(() => undefined);
      throw error;
    }
    await addNote(o.notesFile, target.name, { createdBy: credential.principal.actorId, changes: [`Rolled back to v${version}`], source });
    setTimeout(() => o.restart(), 300);
    return { restarting: true };
  }

  const startInput = z.object({ appId: z.string().max(64), request: z.string().min(3).max(4000).describe('The change, in words') });
  const editInput = z.object({ editId: z.string().max(64) });
  const plugin = definePlugin({
    id: 'code', version: '0.1.0',
    entities: { codeEdit: { schema: codeEditSchema, indexes: ['appId', 'status'],
      description: 'An edit of a code app made from Admin: the conversation, what changed, its checks and status.' } },
    actions: {
      target: {
        title: 'How an app is edited', effect: 'read', idempotent: true,
        description: 'Whether an app is a code app this Admin can edit, and its open edit if any.',
        input: z.object({ appId: z.string().max(64) }),
        output: z.object({ code: z.boolean(), busy: z.string().nullable(), edit: editView.nullable() }),
        handler: async ({ appId }: { appId: string }, ctx: KernelContext) => {
          if (!platform || !options) return { code: false, busy: null, edit: null };
          const { app } = await findApp(platform, ctx, appId, 'app:read');
          if (!codeApp(app.registration.appId)) return { code: false, busy: null, edit: null };
          const open = await openEdit(ctx, appId);
          return { code: true, busy: busyApp, edit: open ? view(await settle(ctx, open)) : null };
        },
      },
      start: {
        title: 'Edit a code app',
        description: 'Ask for a change to a code app. The coding agent changes its source, then its typecheck and tests run; nothing is live until code.publish. One open edit per app. People with the operator role on the app only.',
        input: startInput, output: editView,
        handler: async ({ appId, request }: z.output<typeof startInput>, ctx: KernelContext) => {
          const { credential, app, target } = await editor(ctx, appId);
          if (await openEdit(ctx, appId)) throw new ConflictError('This app already has an open edit; continue it, publish it or discard it');
          if (busyApp) throw new ConflictError(`${busyApp} is being edited; wait until that finishes`);
          const baseSource = await save(await readSource(target.dir));
          const record = await write(() => edits(ctx).create({ appId, name: app.registration.appId, status: 'working',
            requestedBy: credential.principal.actorId, baseSource, source: null, sessionId: null,
            messages: [{ role: 'user', text: request, at: at() }], changes: [], diff: '', checks: [], error: null }));
          startJob(record.id, target, request, null, baseSource);
          return view(record);
        },
      },
      reply: {
        title: 'Continue a code edit',
        description: 'Ask for more changes in an open edit (after the agent finished). People with the operator role only.',
        input: editInput.extend({ request: startInput.shape.request }), output: editView,
        handler: async ({ editId, request }: { editId: string; request: string }, ctx: KernelContext) => {
          const record = await settle(ctx, await edits(ctx).get(editId));
          const { target } = await editor(ctx, record.data.appId);
          if (!['ready', 'failed'].includes(record.data.status)) throw new ConflictError('Wait until the agent has finished');
          if (busyApp) throw new ConflictError(`${busyApp} is being edited; wait until that finishes`);
          const updated = await write(() => edits(ctx).update(editId, { status: 'working', error: null,
            messages: [...record.data.messages, { role: 'user' as const, text: request, at: at() }].slice(-200) }));
          startJob(editId, target, request, record.data.sessionId, record.data.baseSource);
          return view(updated);
        },
      },
      get: {
        title: 'Get a code edit', effect: 'read', idempotent: true,
        description: 'An edit\'s conversation, changed files, diff, checks and status.',
        input: editInput, output: editView,
        handler: async ({ editId }: { editId: string }, ctx: KernelContext) => {
          const record = await edits(ctx).get(editId);
          await findApp(need().p, ctx, record.data.appId, 'app:read');
          return view(await settle(ctx, record));
        },
      },
      discard: {
        title: 'Discard a code edit', effect: 'destructive',
        description: 'Put the app\'s source back as it was before the edit. People with the operator role only.',
        input: editInput, output: editView,
        handler: async ({ editId }: { editId: string }, ctx: KernelContext) => {
          const record = await settle(ctx, await edits(ctx).get(editId));
          const { target } = await editor(ctx, record.data.appId);
          if (!['ready', 'failed'].includes(record.data.status)) throw new ConflictError('Wait until the agent has finished');
          await writeSource(target.dir, await load(record.data.baseSource));
          return view(await write(() => edits(ctx).update(editId, { status: 'discarded' })));
        },
      },
      publish: {
        title: 'Publish a code edit',
        description: 'Build the edited app and restart the gateway: the new build becomes the app\'s next version, recorded with who asked and what changed. Needs every check to pass. People with the operator role only.',
        input: editInput, output: editView.extend({ restarting: z.boolean() }),
        handler: async ({ editId }: { editId: string }, ctx: KernelContext) => {
          const record = await settle(ctx, await edits(ctx).get(editId));
          const { credential, target } = await editor(ctx, record.data.appId);
          if (!view(record).canPublish) throw new ConflictError(record.data.status !== 'ready' ? 'Wait until the agent has finished'
            : !record.data.changes.length ? 'Nothing changed' : 'Publish needs the typecheck and tests to pass');
          const { o } = need();
          const current = await readSource(target.dir);
          if (await save(current) !== record.data.source) throw new ConflictError('The app\'s source changed since this edit finished; ask for the change again');
          await build!(target);
          const asked = record.data.messages.filter(m => m.role === 'user').map(m => m.text.split('\n')[0]!.slice(0, 300));
          await addNote(o.notesFile, target.name, { createdBy: credential.principal.actorId, changes: asked.slice(-20), source: record.data.source! });
          const published = await write(() => edits(ctx).update(editId, { status: 'published' }));
          setTimeout(() => o.restart(), 300);
          return { ...view(published), restarting: true };
        },
      },
    },
    hooks: {
      'code.codeEdit.beforeCreate': () => { if (!writing.getStore()) deny('Code edits are made with code.start.'); },
      'code.codeEdit.beforeUpdate': () => { if (!writing.getStore()) deny('Code edits change only through code actions.'); },
      'code.codeEdit.beforeDelete': () => { deny('Code edits are kept as history.'); },
    },
  });
  return { plugin, restore, enabled: (name: string) => !!platform && !!options && !!codeApp(name) };
}
export type CodeEditing = ReturnType<typeof codePlugin>;
