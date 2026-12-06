import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHarness, type TestHarness } from '@embody/testing';
import { startDevServer } from '@embody/cli';
import { compileGenUiManifest } from '@embody/genui';
import { resolveGenUiPayload } from '@embody/genui/payload';
import { adminPlugins } from '../plugins.js';
import { TEMPLATES } from './templates.js';
import type { AskDesigner } from './assistant.js';
import { previewBindings, previewDocument } from './presentation.js';
import { checkDraft, type Draft } from './spec.js';
import type { PreviewProps } from './schemas.js';
import config from '../../embody.config.js';

let h: TestHarness;
let designer: AskDesigner = () => Promise.reject(new Error('no designer in this test'));
beforeEach(async () => { h = await createTestHarness({ plugins: adminPlugins({ designer: (...args) => designer(...args) }) }); });
afterEach(async () => { await h.close(); });
const save = (spec: unknown, id?: string) => h.call('drafts.save', { spec, ...(id ? { id } : {}) }) as Promise<{ id: string; data: { status: string } }>;
const bookings = structuredClone(TEMPLATES.bookings!) as Draft;

it('ships templates that pass the design checks', async () => {
  for (const [id, template] of Object.entries(TEMPLATES)) expect([id, checkDraft(template)]).toEqual([id, []]);
  expect((await h.call('templates.list', {}) as { id: string }[]).map(t => t.id)).toEqual(['bookings', 'time-off', 'tickets']);
  await expect(h.call('templates.get', { id: 'nope' })).rejects.toThrow('No template');
});

it('rejects invalid specs on every write path, and only publishing may mark a draft deployed', async () => {
  const bad = { ...bookings, buttons: [{ ...bookings.buttons[0]!, value: 'maybe' }] };
  await expect(save(bad)).rejects.toThrow('not a choice of status');
  const draft = await save(bookings);
  expect(draft.data.status).toBe('editing');
  await expect(h.call('drafts.draft.update', { id: draft.id, data: { spec: bad } })).rejects.toThrow('problems');
  await expect(h.call('drafts.draft.update', { id: draft.id, data: { status: 'deployed' } })).rejects.toThrow('Only publishing');
});

it('previews the latest draft; buttons change sample rows only and follow showWhen', async () => {
  await save(TEMPLATES.tickets);
  const draft = await save(bookings);
  const shown = await h.call('preview.show', {}) as PreviewProps;
  expect(shown).toMatchObject({ draftId: draft.id, rows: [{ id: 'row-1', status: 'scheduled' }, {}, {}] });
  const pressed = await h.call('preview.press', { draftId: draft.id, rowId: 'row-1', button: 'confirm' }) as PreviewProps;
  expect(pressed.rows[0]).toMatchObject({ status: 'confirmed' });
  expect(pressed.spec).toEqual(shown.spec);
  await expect(h.call('preview.press', { draftId: draft.id, rowId: 'row-1', button: 'delete-all' })).rejects.toThrow('no "delete-all" button');
});

it('renders grouped record items whose buttons send fixed preview.press payloads', async () => {
  const draft = await save(bookings);
  const document = previewDocument(await h.call('preview.show', { draftId: draft.id }));
  const text = JSON.stringify(document);
  expect(text).toContain('"title":"Mon, Dec 7"');
  expect(text).toContain('"badge":{"text":"Scheduled","tone":"neutral"}');
  const bindings = previewBindings(document);
  // Maria (scheduled): Confirm + Cancel. James (confirmed): Mark completed + Cancel.
  expect(Object.keys(bindings)).toEqual(['confirm-row-1', 'cancel-row-1', 'mark-completed-row-2', 'cancel-row-2', 'confirm-row-3', 'cancel-row-3']);
  expect(resolveGenUiPayload(bindings['cancel-row-2'], {})).toEqual({ draftId: draft.id, rowId: 'row-2', button: 'cancel' });
  // A grouped field is not repeated inside each item, even when the designer marks it as detail.
  const dated = { ...bookings, entity: { ...bookings.entity, fields: bookings.entity.fields.map(f => f.name === 'date' ? { ...f, role: 'detail' as const } : f) } };
  const again = previewDocument(await h.call('preview.show', { draftId: (await save(dated)).id }));
  expect(JSON.stringify(again)).not.toContain('"label":"Date"');
});

it('turns a chat message into a saved draft and keeps the conversation', async () => {
  const seen: number[] = [];
  designer = async (history) => {
    seen.push(history.length);
    // First answer breaks a rule, so the assistant must ask once more with the problems listed.
    return seen.length === 1
      ? { reply: 'Draft ready.', draft: { ...bookings, buttons: [...bookings.buttons, { ...bookings.buttons[0]!, label: 'Also' }] } }
      : { reply: 'Fixed the buttons.', draft: bookings };
  };
  const first = await h.call('assistant.reply', { message: 'Bookings app please' }) as { draftId: string; reply: string; problems: string[] };
  expect(first).toMatchObject({ reply: 'Fixed the buttons.', problems: [] });
  expect(seen).toEqual([1, 3]);
  const stored = await h.call('drafts.draft.get', { id: first.draftId }) as { data: { history: { role: string }[]; spec: Draft } };
  expect(stored.data.history.map(t => t.role)).toEqual(['user', 'assistant']);
  designer = async () => ({ reply: 'Still wrong.', draft: { ...bookings, appId: 'Not Kebab' } });
  const second = await h.call('assistant.reply', { draftId: first.draftId, message: 'rename it' }) as { problems: string[]; reply: string };
  expect(second.problems[0]).toContain('kebab-case');
  expect(((await h.call('drafts.draft.get', { id: first.draftId })) as { data: { spec: Draft } }).data.spec.appId).toBe('bookings');
});

it('exports a config with one action per button', async () => {
  const draft = await save(bookings);
  const { source } = await h.call('export.config', { draftId: draft.id }) as { source: string };
  expect(source).toContain('appId: "bookings"');
  expect(source).toContain('mark_completed: define.action');
});

it('boots and binds both preview actions to the integrity-checked preview view', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'admin-host-'));
  const server = await startDevServer({ ...config, port: 0, sqlitePath: join(dir, 'admin.sqlite') });
  try {
    expect(await (await fetch(`${server.url}/health`)).json()).toMatchObject({ appId: 'admin', ready: true });
    expect(server.targets).toEqual(expect.arrayContaining(['catalog.list', 'lifecycle.disable', 'access.issue', 'assistant.reply', 'preview.show']));
    const manifest = compileGenUiManifest(config);
    expect(manifest.actions['preview.press']!.presentation).toEqual({ view: 'preview' });
    expect(manifest.views?.preview).toMatchObject({ resourceUri: 'ui://admin/preview@0.2.0' });
  } finally { await server.close(); await rm(dir, { recursive: true, force: true }); }
});
