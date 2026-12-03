import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '@embody/cli';
import { compileGenUiManifest, genUiResourceIntegrity } from '@embody/genui';
import config from '../embody.config.js';

it('boots on loopback and publishes an integrity-checked CRM view and domain actions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crm-host-'));
  const server = await startDevServer({ ...config, port: 0, sqlitePath: join(dir, 'crm.sqlite') });
  try {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(await (await fetch(`${server.url}/health`)).json()).toMatchObject({ appId: 'crm', ready: true });
    expect(server.targets).toContain('pipeline.getWorkspace');
    expect(server.targets).toContain('pipeline.quickAdd');
    expect(server.targets).toContain('sales.moveStage');
    expect(server.targets).toContain('workspace.getWorkbench');
    const manifest = compileGenUiManifest(config);
    expect(manifest.actions['workspace.getWorkbench'].presentation).toEqual({ view: 'workbench' });
    expect(manifest.views?.workbench).toMatchObject({ resourceUri: 'ui://crm/workbench@0.2.0',
      integrity: genUiResourceIntegrity(config.genui.views.workbench.resource), callableTargets: ['sales.moveStage', 'workspace.getWorkbench'] });
    expect(config.genui.views.workbench.resource.text).toContain("connect-src 'none'");
  } finally { await server.close(); await rm(dir, { recursive: true, force: true }); }
});

it('retains CRM companies, contacts, lead stages and history across a database restart', async () => {
  const { createAppHost } = await import('@embody/host');
  const dir = await mkdtemp(join(tmpdir(), 'minimal-crm-persist-'));
  const filename = join(dir, 'crm.sqlite');
  const principal = { orgId: 'local', actorId: 'owner', actorType: 'human' as const, roles: ['owner'], scopes: ['pipeline:*', 'relationships:*'] };
  const open = () => createAppHost(config, { env: { NODE_ENV: 'development', PORT: '3033', DATABASE_FILE: filename }, developmentPrincipal: principal });
  let runtime = await open();
  try {
    const call = (target: string, input: unknown) => runtime.kernel.execute(target, input, { principal });
    const created = await call('pipeline.quickAdd', { title: 'Persisted lead', companyName: 'Persistent Co', personName: 'Alex' }) as { id: string };
    await call('pipeline.saveLead', { id: created.id, expectedRevision: 0, patch: { stage: 'proposal', followUp: '2026-11-01' } });
    const before = await call('pipeline.getWorkspace', {}) as { companies: { id: string }[] };
    const activity = await call('pipeline.getActivity', { accountId: before.companies[0].id });
    await runtime.stop(); runtime = await open();
    expect(await call('pipeline.getWorkspace', {})).toEqual(before);
    expect(await call('pipeline.getActivity', { accountId: before.companies[0].id })).toEqual(activity);
  } finally { await runtime.stop(); await rm(dir, { recursive: true, force: true }); }
});
