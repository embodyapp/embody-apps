import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHarness, type TestHarness } from '@embody/testing';
import { startDevServer } from '@embody/cli';
import { compileGenUiManifest } from '@embody/genui';
import { resolveGenUiPayload } from '@embody/genui/payload';
import { plugins } from './plugins/index.js';
import { TEMPLATES } from './plugins/templates.js';
import { previewBindings, previewDocument } from './presentation.js';
import type { PreviewProps } from './schemas.js';
import config from '../embody.config.js';

let h: TestHarness;
beforeEach(async () => { h = await createTestHarness({ plugins }); });
afterEach(async () => { await h.close(); });
const save = (spec: unknown, id?: string) => h.call('drafts.save', { spec, ...(id ? { id } : {}) }) as Promise<{ id: string; data: { status: string } }>;
const timeOff = structuredClone(TEMPLATES['time-off']!);

it('lists templates and saves one as a draft', async () => {
  expect((await h.call('templates.list', {}) as { id: string }[]).map(t => t.id)).toEqual(['time-off', 'tickets', 'approvals']);
  const spec = await h.call('templates.get', { id: 'tickets' });
  const draft = await save(spec);
  expect(draft.data.status).toBe('editing');
  await expect(h.call('templates.get', { id: 'nope' })).rejects.toThrow('No template');
});

it('rejects invalid specs on every write path, and only publishing may mark a draft deployed', async () => {
  const bad = { ...timeOff, buttons: [{ label: 'Approve', field: 'status', value: 'maybe' }] };
  await expect(save(bad)).rejects.toThrow('not a choice of status');
  const draft = await save(timeOff);
  await expect(save(bad, draft.id)).rejects.toThrow('not a choice of status');
  await expect(h.call('drafts.draft.update', { id: draft.id, data: { spec: bad } })).rejects.toThrow('problems');
  await expect(h.call('drafts.draft.create', { data: { name: 'x', status: 'deployed', spec: timeOff, rows: [], savedAt: new Date().toISOString() } })).rejects.toThrow('Only publishing');
  await expect(h.call('drafts.draft.update', { id: draft.id, data: { status: 'deployed' } })).rejects.toThrow('Only publishing');
});

it('previews the latest draft and lets buttons change sample rows only', async () => {
  await save(TEMPLATES.tickets);
  const draft = await save(timeOff);
  const shown = await h.call('preview.show', {}) as PreviewProps;
  expect(shown).toMatchObject({ draftId: draft.id, name: 'Time Off', rows: [{ id: 'row-1', status: 'pending' }] });
  const pressed = await h.call('preview.press', { draftId: draft.id, rowId: 'row-1', button: 'approve' }) as PreviewProps;
  expect(pressed.rows[0]).toMatchObject({ status: 'approved' });
  expect(pressed.spec).toEqual(shown.spec);
  await expect(h.call('preview.press', { draftId: draft.id, rowId: 'row-1', button: 'delete-all' })).rejects.toThrow('no "delete-all" button');
  await expect(h.call('preview.press', { draftId: draft.id, rowId: 'row-9', button: 'approve' })).rejects.toThrow('no sample row');
  // Saving the spec again resets the sample rows.
  await save(timeOff, draft.id);
  expect((await h.call('preview.show', { draftId: draft.id }) as PreviewProps).rows[0]).toMatchObject({ status: 'pending' });
});

it('renders a standard document whose buttons send fixed preview.press payloads', async () => {
  const draft = await save(TEMPLATES.tickets);
  const document = previewDocument(await h.call('preview.show', { draftId: draft.id }));
  const text = JSON.stringify(document);
  expect(text).toContain('Open tickets');
  expect(text).toContain('Cannot log in');
  const bindings = previewBindings(document);
  expect(Object.keys(bindings)).toEqual(['close-row-1', 'escalate-row-1', 'close-row-2', 'escalate-row-2']);
  expect(resolveGenUiPayload(bindings['close-row-2'], {})).toEqual({ draftId: draft.id, rowId: 'row-2', button: 'close' });
});

it('exports a config with one action per button', async () => {
  const draft = await save(timeOff);
  const { fileName, source } = await h.call('export.config', { draftId: draft.id }) as { fileName: string; source: string };
  expect(fileName).toBe('embody.config.ts');
  expect(source).toContain('appId: "time-off"');
  expect(source).toContain('approve: define.action');
  expect(source).toContain('decline: define.action');
});

it('boots and binds both preview actions to the integrity-checked preview view', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'builder-host-'));
  const server = await startDevServer({ ...config, port: 0, sqlitePath: join(dir, 'builder.sqlite') });
  try {
    expect(await (await fetch(`${server.url}/health`)).json()).toMatchObject({ appId: 'builder', ready: true });
    expect(server.targets).toEqual(expect.arrayContaining(['drafts.save', 'preview.show', 'preview.press', 'export.config', 'templates.list']));
    const manifest = compileGenUiManifest(config);
    expect(manifest.actions['preview.show']!.presentation).toEqual({ view: 'preview' });
    expect(manifest.actions['preview.press']!.presentation).toEqual({ view: 'preview' });
    expect(manifest.views?.preview).toMatchObject({ resourceUri: 'ui://builder/preview@0.1.0', callableTargets: ['preview.press', 'preview.show'] });
    expect(config.genui.views.preview.resource.text).toContain("connect-src 'none'");
  } finally { await server.close(); await rm(dir, { recursive: true, force: true }); }
});
