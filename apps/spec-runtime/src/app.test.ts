import { afterEach, describe, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@embody/testing';
import { compileHostPresentation } from '@embody/host';
import { parseGenUiDocument, type GenUiNode } from '@embody/genui/document';
import { createSpecApp, loadSpec, SPEC_ENV, specTargets, type SpecViewProps } from './app.js';
import { TEMPLATES } from './templates.js';
import { toDocument, type Draft } from './spec.js';
import { CONFIG_PLACEHOLDER, literalBindings } from './view.js';

let h: TestHarness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const boot = async (spec: Draft) => {
  const app = createSpecApp(spec);
  h = await createTestHarness({ plugins: app.plugins, tenantId: 'org_spec0001' });
  return { app, h, names: specTargets(spec) };
};
const actionsIn = (node: GenUiNode): string[] => [
  ...(node.type === 'actions' ? node.actions.map(a => a.event.intent === 'invoke' ? a.event.target : '') : []),
  ...('children' in node ? node.children.flatMap(actionsIn) : []),
  ...(node.type === 'list' ? node.items.flatMap(actionsIn) : []),
];

describe.each(Object.entries(TEMPLATES))('the %s template as a spec app', (_id, spec) => {
  it('boots with CRUD, a read view and one action per button, and seeds only when asked', async () => {
    const { app, h, names } = await boot(spec);
    const presentation = compileHostPresentation(app, h.kernel.manifest);
    const actions = presentation.manifest.actions as Record<string, { presentation?: { view: string }; generated?: boolean }>;
    expect(actions[names.read]?.presentation?.view).toBe('records');
    for (const op of ['create', 'get', 'list', 'update', 'delete'])
      expect(actions[`${names.plugin}.${names.entity}.${op}`]?.generated).toBe(true);
    for (const { target } of names.buttons) expect(actions[target]).toBeDefined();
    const view = presentation.manifest.views!['records']!;
    expect([...view.callableTargets].sort()).toEqual([names.read, ...names.buttons.map(b => b.target)].sort());

    expect((await h.call(names.read, {}) as SpecViewProps).rows).toEqual([]);
    expect(await h.call(names.seed, {})).toEqual({ created: spec.samples.length });
    expect(await h.call(names.seed, {})).toEqual({ created: 0 });
    const shown = await h.call(names.read, {}) as SpecViewProps;
    expect(shown.rows).toHaveLength(spec.view.kind === 'card' ? 1 : spec.samples.length);

    // The view's buttons call this app's real actions, with only the row id bound.
    const document = parseGenUiDocument(toDocument(spec, shown.rows as never));
    const targets = new Set(actionsIn(document.root));
    for (const target of targets) expect(names.buttons.map(b => b.target)).toContain(target);
    expect(targets.size).toBeGreaterThan(0);
    expect(Object.values(literalBindings(document)).length).toBeGreaterThan(0);
  });

  it('runs each button on real records and refuses it outside showWhen', async () => {
    const { h, names } = await boot(spec);
    const field = (name: string) => spec.entity.fields.find(f => f.name === name)!;
    const base = Object.fromEntries(spec.samples[0]!.values.map(v => [v.field, v.value]));
    for (const { button, target } of names.buttons) {
      for (const choice of field(button.field).choices) {
        const created = await h.call(`${names.plugin}.${names.entity}.create`, { data: { ...base, [button.field]: choice.value } }) as { id: string };
        const allowed = button.showWhen.length === 0 || button.showWhen.includes(choice.value) || choice.value === button.value;
        if (allowed) {
          expect(await h.call(target, { id: created.id })).toMatchObject({ id: created.id, [button.field]: button.value });
        } else {
          await expect(h.call(target, { id: created.id })).rejects.toThrow('only allowed when');
          const after = await h.call(`${names.plugin}.${names.entity}.get`, { id: created.id }) as { data: Record<string, string> };
          expect(after.data[button.field]).toBe(choice.value);
        }
      }
    }
  });
});

it('reads the spec from EMBODY_APP_SPEC and writes it into the view resource', async () => {
  const previous = process.env[SPEC_ENV];
  process.env[SPEC_ENV] = JSON.stringify({ ...TEMPLATES['time-off'], view: { ...TEMPLATES['time-off']!.view, title: '</script><b>x' } });
  try {
    const app = createSpecApp();
    expect(app.appId).toBe('time-off');
    const html = app.genui.views['records']!.resource.text;
    expect(html).not.toContain(CONFIG_PLACEHOLDER);
    expect(html).toContain('"time-off.approve":"time-off__time_off_approve"');
    expect(html).not.toContain('</script><b>x');
  } finally {
    if (previous === undefined) delete process.env[SPEC_ENV]; else process.env[SPEC_ENV] = previous;
  }
});

it('refuses invalid specs and checks typed fields', async () => {
  expect(() => loadSpec(undefined)).toThrow(SPEC_ENV);
  expect(() => createSpecApp({ ...TEMPLATES.bookings!, appId: 'Not Kebab' })).toThrow('kebab-case');
  expect(() => createSpecApp({ appName: 'x' })).toThrow('invalid');
  const bookings = TEMPLATES.bookings!;
  expect(() => createSpecApp({ ...bookings, buttons: [...bookings.buttons, { ...bookings.buttons[0]!, style: 'secondary' }] }))
    .toThrow('same action name');
  expect(() => createSpecApp({ ...bookings, appId: 'admin' })).toThrow('built-in');
  const { h, names } = await boot(TEMPLATES.bookings!);
  await expect(h.call(`${names.plugin}.${names.entity}.create`, { data: { invitee: 'A', status: 'maybe' } })).rejects.toThrow();
  await expect(h.call(`${names.plugin}.${names.entity}.create`, { data: { invitee: 'A', status: 'scheduled', date: 'soon' } })).rejects.toThrow();
  expect(await h.call(`${names.plugin}.${names.entity}.create`, { data: { invitee: 'A', status: 'scheduled', date: '2026-12-09', startTime: '10:00' } }))
    .toMatchObject({ data: { invitee: 'A' } });
});
