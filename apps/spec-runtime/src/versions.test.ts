import { describe, expect, it } from 'vitest';
import { createSpecApp, specTargets } from './app.js';
import { TEMPLATES } from './templates.js';
import type { Draft } from './spec.js';
import { diffSpecs, resolveAnswers, rollbackProblems, type RecordStats } from './versions.js';

const bookings = TEMPLATES.bookings!;
const fields = bookings.entity.fields;
const withFields = (next: Draft['entity']['fields'], spec: Draft = bookings): Draft => ({ ...spec, entity: { ...spec.entity, fields: next } });
const stats: RecordStats = { total: 3, fields: { status: { filled: 3, values: { scheduled: 1, cancelled: 2 } }, email: { filled: 1, values: { 'a@b.c': 1 } } } };

describe('diffSpecs', () => {
  it('lists safe changes', () => {
    const next: Draft = {
      ...withFields([
        ...fields.map(f => f.name === 'invitee' ? { ...f, label: 'Guest' } : f.name === 'email' ? { ...f, role: 'subtitle' as const } : f.name !== 'status' ? f
          : { ...f, choices: [...f.choices.map(c => c.value === 'confirmed' ? { ...c, tone: 'success' as const } : c), { value: 'noShow', label: 'No show', tone: 'warning' as const }] }),
        { name: 'notes', label: 'Notes', type: 'text', role: 'detail', choices: [] },
      ]),
      view: { kind: 'list', title: 'All bookings', groupBy: '' },
      buttons: [...bookings.buttons.slice(1), { label: 'Reopen', field: 'status', value: 'scheduled', style: 'secondary', showWhen: ['completed'] }],
    };
    const diff = diffSpecs(bookings, next);
    expect(diff.refused).toEqual([]);
    expect(diff.decisions).toEqual([]);
    expect(diff.safe).toEqual(expect.arrayContaining(['Renamed "Invitee" to "Guest"', '"Email" is now shown as subtitle', '"Confirmed" is now success',
      'Added "No show" to Status', 'Added the field "Notes" (empty on existing records)', 'Retitled the view "All bookings"',
      'The view is no longer grouped', 'Added the button "Reopen"', 'Removed the button "Confirm"']));
  });

  it('asks for decisions on removed choice values and fields', () => {
    const next = withFields(fields.filter(f => f.name !== 'email').map(f => f.name !== 'status' ? f : { ...f, choices: f.choices.filter(c => c.value !== 'cancelled') }),
      { ...bookings, buttons: bookings.buttons.filter(b => b.value !== 'cancelled') });
    const diff = diffSpecs(bookings, next);
    expect(diff.decisions).toEqual([
      { kind: 'removeField', field: 'email', fieldLabel: 'Email', type: 'text' },
      { kind: 'remapChoice', field: 'status', fieldLabel: 'Status', value: 'cancelled', valueLabel: 'Cancelled',
        options: [{ value: 'scheduled', label: 'Scheduled' }, { value: 'confirmed', label: 'Confirmed' }, { value: 'completed', label: 'Completed' }] },
    ]);
    // Unanswered remap for used values blocks; the field defaults to hidden.
    expect(resolveAnswers(diff, stats, { choices: [], fields: [] }).problems).toEqual(['Choose what 2 records with Status "Cancelled" become.']);
    expect(resolveAnswers(diff, { total: 1, fields: {} }, { choices: [], fields: [] })).toEqual({ problems: [], migration: { remap: [], clear: [] } });
    expect(resolveAnswers(diff, stats, { choices: [{ field: 'status', value: 'cancelled', to: 'scheduled' }], fields: [{ field: 'email', action: 'delete' }] }))
      .toEqual({ problems: [], migration: { remap: [{ field: 'status', from: 'cancelled', to: 'scheduled' }], clear: ['email'] } });
  });

  it('refuses type changes, identity changes, losing every title and reusing a kept name with another type', () => {
    const next = withFields(fields.map(f => f.name === 'invitee' ? { ...f, role: 'detail' as const } : f.name === 'startTime' ? { ...f, type: 'text' as const }
      : f.name === 'eventType' ? { ...f, role: 'title' as const, name: 'kind' } : f));
    const diff = diffSpecs(bookings, { ...next, appId: 'other' });
    expect(diff.refused).toEqual([
      'The app id stays "bookings" while editing.',
      '"Start time" can\'t change from a time to text: existing records hold a time. Add a new field instead.',
      'Keep at least one title field the live version has, or existing records would have no name.',
    ]);
    const retired = [{ name: 'room', label: 'Room', type: 'number' as const, role: 'detail' as const, choices: [] }];
    expect(diffSpecs(bookings, withFields([...fields, { ...retired[0]!, type: 'text' }]), { retired }).refused[0]).toMatch(/kept a number data under "room"/);
    expect(diffSpecs(bookings, withFields([...fields, retired[0]!]), { retired }).safe).toContain('Brought back "Room" with its kept data');
  });
});

it('rollbackProblems lists stored values the target version does not have', () => {
  const target = withFields(fields.map(f => f.name !== 'status' ? f : { ...f, choices: f.choices.filter(c => c.value !== 'cancelled') }));
  expect(rollbackProblems(target, stats)).toEqual(['2 records have Status "cancelled", which this version doesn\'t list.']);
  expect(rollbackProblems(bookings, stats)).toEqual([]);
});

describe('stored records across versions', () => {
  it('reads and updates records written before a field was added, and refuses undeclared keys', async () => {
    const v2 = withFields([...fields, { name: 'room', label: 'Room', type: 'choice', role: 'detail',
      choices: [{ value: 'a', label: 'A', tone: 'neutral' }] }]);
    const names = specTargets(v2);
    const { SqliteStorage } = await import('@embody/storage');
    const { Kernel } = await import('@embody/core');
    const storage = new SqliteStorage({ filename: ':memory:' });
    await storage.ensureSchema();
    const principal = { orgId: 'org_spec0001', actorId: 'p', actorType: 'human' as const, roles: [], scopes: ['*'] };
    const v1kernel = new Kernel({ plugins: createSpecApp(bookings).plugins, storage });
    await v1kernel.boot();
    const old = await v1kernel.execute(`${names.plugin}.${names.entity}.create`, { data: { invitee: 'Ana', status: 'scheduled' } }, principal) as { id: string };
    const v2kernel = new Kernel({ plugins: createSpecApp(v2).plugins, storage });
    await v2kernel.boot();
    const run = (target: string, input: object) => v2kernel.execute(target, input, principal);
    expect(await run(`${names.plugin}.confirm`, { id: old.id })).toMatchObject({ status: 'confirmed' });
    expect(await run(`${names.plugin}.${names.entity}.update`, { id: old.id, data: { email: 'a@b.c' } })).toMatchObject({ data: { email: 'a@b.c' } });
    await expect(run(`${names.plugin}.${names.entity}.create`, { data: { invitee: 'Ben', status: 'scheduled' } })).rejects.toThrow('needs Room');
    await expect(run(`${names.plugin}.${names.entity}.create`, { data: { invitee: 'Ben', status: 'scheduled', room: 'a', extra: 1 } })).rejects.toThrow('has no field "extra"');
    await expect(run(`${names.plugin}.${names.entity}.update`, { id: old.id, data: { extra: 'x' } })).rejects.toThrow('has no field "extra"');
    await storage.close();
  });

  it('keeps data a version does not declare through its updates', async () => {
    const full = createSpecApp(bookings);
    const names = specTargets(bookings);
    // The same storage under a version without email: the update keeps it.
    const lean = withFields(fields.filter(f => f.name !== 'email'));
    const app = createSpecApp(lean);
    const { SqliteStorage } = await import('@embody/storage');
    const { Kernel } = await import('@embody/core');
    const storage = new SqliteStorage({ filename: ':memory:' });
    await storage.ensureSchema();
    const principal = { orgId: 'org_spec0001', actorId: 'p', actorType: 'human' as const, roles: [], scopes: ['*'] };
    const before = new Kernel({ plugins: full.plugins, storage });
    await before.boot();
    const record = await before.execute(`${names.plugin}.${names.entity}.create`, { data: { invitee: 'Ana', status: 'scheduled', email: 'ana@example.com' } }, principal) as { id: string };
    const after = new Kernel({ plugins: app.plugins, storage });
    await after.boot();
    await after.execute(`${names.plugin}.confirm`, { id: record.id }, principal);
    const read = await before.execute(`${names.plugin}.${names.entity}.get`, { id: record.id }, principal) as { data: Record<string, unknown> };
    expect(read.data).toMatchObject({ status: 'confirmed', email: 'ana@example.com' });
    await storage.close();
  });
});
