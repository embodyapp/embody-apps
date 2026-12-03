import { expect, it } from 'vitest';
import { Pool } from 'pg';
import { newCredential, type GatewayStore } from '@embody/gateway';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startDemo } from './runtime.js';
import { provisionDatabase } from './provision.js';
import { databaseConfig, openRuntimeStorage } from './storage.js';
import { DEMO_APPS, DEMO_PORTS, openPlatformStore, provisionPlatform, renameOrg } from './platform.js';
import type { AppDefinition } from '@embody/host';

const adminUrl = process.env.DEMO_TEST_DATABASE_URL;
const ws = 'ws_demo0001';
it.skipIf(!adminUrl)('hosted profile: platform store, org rename, MCP, GenUI, admin routes, denials, events and restart persistence', async () => {
  const url = new URL(adminUrl!);
  if (!['127.0.0.1','localhost'].includes(url.hostname)) throw new Error('Integration test requires a disposable loopback PostgreSQL database');
  const admin = { connectionString: adminUrl, ssl: false as const };
  const reset = new Pool(admin);
  try { await reset.query('DROP SCHEMA IF EXISTS embody_kanban CASCADE; DROP SCHEMA IF EXISTS embody_crm CASCADE; DROP SCHEMA IF EXISTS embody_platform CASCADE'); }
  finally { await reset.end(); }
  await provisionDatabase(admin, { kanban:'kanban-disposable', crm:'crm-disposable' });
  await provisionPlatform(admin, 'platform-disposable');
  const connection = (name: string) => { const u = new URL(adminUrl!);u.username=`embody_${name}_runtime`;u.password=`${name}-disposable`;return u.toString(); };
  const definitions: AppDefinition[] = [];
  for (const name of ['kanban','crm']) {
    const imported = await import(new URL(`../../${name}/dist/embody.config.js`,import.meta.url).href);
    definitions.push(imported.default as AppDefinition);
  }
  const openApps = async () => Promise.all(definitions.map(async definition => ({ definition,
    port: DEMO_PORTS[definition.appId as keyof typeof DEMO_PORTS],
    storage: await openRuntimeStorage(connection(definition.appId), `embody_${definition.appId}`) })));

  // Data written under the legacy org id before the switch must survive the rename.
  const legacyApps = await openApps();
  const legacy = await legacyApps[1]!.storage.transaction('demo', tx => tx.entities.create('demo','account',{data:{name:'Legacy account',status:'active'}}));
  await Promise.all(legacyApps.map(app => app.storage.close()));
  const report = await renameOrg(admin, 'demo', ws);
  expect(report.embody_crm?.embody_entities).toBe(1);
  await expect(renameOrg(admin, 'demo', ws)).resolves.toBeDefined(); // nothing left to move; no clash on empty source

  const store: GatewayStore = await openPlatformStore(connection('platform'));
  await store.createWorkspace(ws);
  const issue = async (actorId: string, roles: ('app-caller'|'operator')[], scopes: string[]) => {
    const { token, credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now()+86_400_000).toISOString(),
      grants: Object.values(DEMO_APPS).flatMap(appId => roles.map(role => ({ workspaceId: ws, appId, role }))),
      principal: { orgId: ws, actorId, actorType: 'human', roles: [], scopes } });
    await store.putCredential(credential, null);
    return token;
  };
  const ownerScopes = ['kanban:*','crm:*','tracker:*','relationships:*','pipeline:*','workspace:*','sales:*','success:*'];
  const ownerToken = await issue('owner', ['app-caller','operator'], ownerScopes);
  const readerToken = await issue('reader', ['app-caller'], ['kanban:tracker.getBoard','tracker:getBoard']);
  const consoleToken = await issue('console', ['operator'], ownerScopes);
  const owner = { orgId: ws, actorId:'owner', actorType:'human' as const, roles:[], scopes: ownerScopes };

  const start = async () => startDemo({ workspaceId: ws, store, signingKey: Buffer.alloc(32,7), port: 0, host: '127.0.0.1', apps: await openApps() });
  let demo = await start();
  const clients: Client[] = [];
  const connect = async (token: string) => {
    const client = new Client({name:'demo-test',version:'1.0.0'},{capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}}});
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${demo.workspaceUrl}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    return client;
  };
  const adminCall = async (path: string, body?: unknown) => {
    const response = await fetch(`${demo.workspaceUrl}/api/admin${path}`, { method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${consoleToken}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() as any };
  };
  try {
    expect((await fetch(`${demo.workspaceUrl}/api/catalog`)).status).toBe(401);
    expect([401, 404]).toContain((await fetch(`${demo.url}/mcp`,{method:'POST'})).status); // only workspace-prefixed routes work
    expect((await fetch(`${demo.workspaceUrl}/mcp`,{headers:{Authorization:`Bearer ${ownerToken}`}})).status).toBe(405);
    expect((await fetch(`${demo.hosts[0]!.endpoint}/execute`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({protocolVersion:1,target:'tracker.getBoard',input:{}})})).status).toBe(401);

    const client = await connect(ownerToken);
    const tools = await client.listTools();
    expect(tools.tools.map(t=>t.name)).toEqual(expect.arrayContaining(['kanban__tracker_get_board','crm__pipeline_get_workspace']));
    const call = async (name: string, args: Record<string,unknown> = {}) => {
      const r = await client.callTool({name,arguments:args});
      if (r.isError) throw new Error(JSON.stringify(r));
      return (r.structuredContent ?? JSON.parse((r.content as {text:string}[])[0]!.text)) as any;
    };
    await call('kanban__tracker_get_board');
    for (const uri of ['ui://kanban/board@2.0.0','ui://crm/crm@1.0.0'])
      expect((await client.readResource({uri})).contents[0]).toMatchObject({uri,mimeType:'text/html;profile=mcp-app'});
    // Renamed legacy row is visible through the hosted gateway.
    expect(JSON.stringify(await call('crm__relationships_account_list'))).toContain(legacy.id);

    const reader = await connect(readerToken);
    expect((await reader.listTools()).tools.map(t=>t.name)).toEqual(['kanban__tracker_get_board']);
    expect((await reader.callTool({name:'crm__pipeline_quick_add',arguments:{title:'Denied',companyName:'Denied'}})).isError).toBe(true);
    const lead = await call('crm__pipeline_quick_add',{title:'Persistent PG demo',companyName:'Disposable database test'});

    // Request-bound event drain runs under the workspace org id.
    const crmHost = demo.hosts[1]!;
    await crmHost.storage.transaction(ws, async tx => {
      const account = await tx.entities.create(ws,'account',{data:{name:'Won fixture',status:'active'}});
      const opportunity = await tx.entities.create(ws,'opportunity',{data:{accountId:account.id,stage:'won',ownerId:'owner'}});
      await tx.outbox.enqueue(ws,{eventName:'sales.opportunity.won',payload:{opportunityId:opportunity.id}});
    });
    await call('crm__pipeline_get_workspace');
    expect(await crmHost.kernel.execute('success.engagement.list',{}, {principal:owner})).toHaveLength(1);

    // Admin routes: list, disable (calls refused), revoke, and the console credential cannot call tools.
    const listed = await adminCall('/apps');
    expect(listed.body.apps.map((a: any) => [a.name, a.state])).toEqual([['crm','ready'],['kanban','ready']]);
    const crm = listed.body.apps.find((a: any) => a.name === 'crm');
    expect((await adminCall(`/apps/${crm.appId}/state`, { state: 'disabled', expectedRevision: crm.revision })).body.state).toBe('disabled');
    expect((await client.callTool({name:'crm__pipeline_get_workspace',arguments:{}})).isError).toBe(true);
    const detail = await adminCall(`/apps/${DEMO_APPS.kanban}`);
    const readerCredential = detail.body.credentials.find((c: any) => c.name === 'reader');
    expect((await adminCall(`/credentials/${readerCredential.id}/revoke`, { expectedRevision: readerCredential.revision })).body.revoked).toBe(true);
    expect((await fetch(`${demo.workspaceUrl}/api/catalog`,{headers:{Authorization:`Bearer ${readerToken}`}})).status).toBe(401);
    expect((await fetch(`${demo.workspaceUrl}/api/execute/kanban/tracker.getBoard`,{method:'POST',
      headers:{Authorization:`Bearer ${consoleToken}`,'content-type':'application/json'},body:'{}'})).status).toBeGreaterThanOrEqual(400);

    // RLS / schema isolation is unchanged.
    const kernel = demo.hosts[0]!.kernel;
    expect(await kernel.execute('tracker.project.list',{}, {principal:{...owner,orgId:'other'}})).toEqual([]);
    const db = new Pool(databaseConfig(connection('kanban'),'embody_kanban'));
    try {
      await expect(db.query('SELECT * FROM embody_crm.embody_entities')).rejects.toThrow(/permission denied/);
      await expect(db.query('SELECT * FROM embody_platform.embody_platform_credentials')).rejects.toThrow(/permission denied/);
    } finally { await db.end(); }

    // Restart: disabled state, revocation and data persist; registration sync does not re-enable.
    await Promise.all(clients.map(c=>c.close()));clients.length=0;
    await demo.stop();
    demo = await start();
    const after = await adminCall('/apps');
    expect(after.body.apps.map((a: any) => [a.name, a.state])).toEqual([['crm','disabled'],['kanban','ready']]);
    const fresh = await connect(ownerToken);
    expect((await fresh.callTool({name:'kanban__tracker_get_board',arguments:{}})).isError).toBeFalsy();
    const current = after.body.apps.find((a: any) => a.name === 'crm');
    await adminCall(`/apps/${current.appId}/state`, { state: 'enabled', expectedRevision: current.revision });
    expect(JSON.stringify(await fresh.callTool({name:'crm__pipeline_get_workspace',arguments:{}}))).toContain(lead.id);
  } finally { await Promise.all(clients.map(c=>c.close())); await demo.stop(); await store.close(); }
});
