import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { hashApiKey } from '@embody/gateway';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startDemo } from './runtime.js';
import { provisionDatabase } from './provision.js';
import { databaseConfig, openRuntimeStorage } from './storage.js';
import type { AppDefinition } from '@embody/host';

const adminUrl = process.env.DEMO_TEST_DATABASE_URL;
it.skipIf(!adminUrl)('preserves real PostgreSQL invariants, MCP, GenUI, access denials, events and restart persistence', async () => {
  const url = new URL(adminUrl!);
  if (!['127.0.0.1','localhost'].includes(url.hostname)) throw new Error('Integration test requires a disposable loopback PostgreSQL database');
  const reset = new Pool({ connectionString: adminUrl, ssl: false });
  try { await reset.query('DROP SCHEMA IF EXISTS embody_kanban CASCADE; DROP SCHEMA IF EXISTS embody_crm CASCADE'); }
  finally { await reset.end(); }
  await provisionDatabase({ connectionString: adminUrl, ssl: false }, { kanban:'kanban-disposable', crm:'crm-disposable' });
  const connection = (name: string) => { const u = new URL(adminUrl!);u.username=`embody_${name}_runtime`;u.password=`${name}-disposable`;return u.toString(); };
  const ownerToken = randomBytes(32).toString('hex');
  const readerToken = randomBytes(32).toString('hex');
  const owner = { orgId:'demo',actorId:'owner',actorType:'human' as const,roles:['owner'],scopes:['kanban:*','crm:*','tracker:*','relationships:*','pipeline:*','workspace:*','sales:*','success:*'] };
  const records = [{ id:'owner',hash:hashApiKey(ownerToken),principal:owner }, {id:'reader',hash:hashApiKey(readerToken),principal:{ ...owner,actorId:'reader',roles:[],scopes:['kanban:tracker.getBoard','tracker:getBoard'] }}];
  const definitions: AppDefinition[] = [];
  for (const name of ['kanban','crm']) {
    const imported = await import(new URL(`../../${name}/dist/embody.config.js`,import.meta.url).href);
    definitions.push(imported.default as AppDefinition);
  }
  const start = async () => startDemo({orgId:'demo', records, signingKey:Buffer.alloc(32,7),port:0,host:'127.0.0.1',
    apps:await Promise.all(definitions.map(async definition => ({definition,storage:await openRuntimeStorage(connection(definition.appId),`embody_${definition.appId}`)}))) });
  let demo = await start();
  const clients: Client[] = [];
  const connect = async (token: string, app = '') => {
    const client = new Client({name:'demo-test',version:'1.0.0'},{capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}}});
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${demo.url}/mcp${app}`),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    return client;
  };
  try {
    expect((await fetch(`${demo.url}/api/catalog`)).status).toBe(401);
    expect((await fetch(`${demo.url}/__inspector`)).status).toBe(404);
    expect((await fetch(`${demo.url}/register`,{method:'POST'})).status).toBe(404);
    expect((await fetch(`${demo.hosts[0].endpoint}/execute`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({protocolVersion:1,target:'tracker.getBoard',input:{}})})).status).toBe(401);
    const client = await connect(ownerToken);
    const tools = await client.listTools();
    expect(tools.tools.map(t=>t.name)).toEqual(expect.arrayContaining(['kanban__tracker_get_board','crm__pipeline_get_workspace']));
    const call = async (name: string, args: Record<string,unknown> = {}) => {
      const r = await client.callTool({name,arguments:args});
      if (r.isError) throw new Error(JSON.stringify(r));
      return (r.structuredContent ?? JSON.parse((r.content as {text:string}[])[0].text)) as any;
    };
    await call('kanban__tracker_get_board');await call('crm__pipeline_get_workspace');
    for (const uri of ['ui://kanban/board@2.0.0','ui://crm/crm@1.0.0']) {
      expect((await client.readResource({uri})).contents[0]).toMatchObject({uri,mimeType:'text/html;profile=mcp-app'});
    }
    const reader = await connect(readerToken);
    expect((await reader.listTools()).tools.map(t=>t.name)).toEqual(['kanban__tracker_get_board']);
    expect((await reader.callTool({name:'crm__pipeline_quick_add',arguments:{title:'Denied',companyName:'Denied'}})).isError).toBe(true);
    const lead = await call('crm__pipeline_quick_add',{title:'Persistent PG demo',companyName:'Disposable database test'});
    const project = await call('kanban__tracker_project_create',{data:{name:'Serializable graph'}});
    const a = await call('kanban__tracker_task_create',{data:{projectId:project.id,title:'A'}});
    const b = await call('kanban__tracker_task_create',{data:{projectId:project.id,title:'B'}});
    const kernel = demo.hosts[0].kernel;
    const concurrent = await start(); // Independent pools model overlapping Cloud Run revisions.
    try {
      const results = await Promise.allSettled([
        kernel.execute('tracker.task.update',{id:a.id,data:{blockerIds:[b.id]}},{principal:owner}),
        concurrent.hosts[0].kernel.execute('tracker.task.update',{id:b.id,data:{blockerIds:[a.id]}},{principal:owner}),
      ]);
      expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(1);
    } finally { await concurrent.stop(); }
    const isolated = await kernel.execute('tracker.project.list',{}, {principal:{...owner,orgId:'other'}});
    expect(isolated).toEqual([]);
    const db = new Pool(databaseConfig(connection('kanban'),'embody_kanban'));
    try {
      await expect(db.query('SELECT * FROM embody_crm.embody_entities')).rejects.toThrow(/permission denied/);
      expect((await db.query('SELECT * FROM embody_entities')).rows).toEqual([]); // No app.current_org outside transaction.
    } finally {await db.end();}
    // Publish a real won-opportunity event, then trigger a gateway call to drain it.
    const crm = demo.hosts[1];
    await crm.storage.transaction('demo',async tx => {
      const account = await tx.entities.create('demo','account',{data:{name:'Won fixture',status:'active'}});
      const opportunity = await tx.entities.create('demo','opportunity',{data:{accountId:account.id,stage:'won',ownerId:'owner'}});
      await tx.outbox.enqueue('demo',{eventName:'sales.opportunity.won',payload:{opportunityId:opportunity.id}});
    });
    await call('crm__pipeline_get_workspace');
    const engagements = await crm.kernel.execute('success.engagement.list',{}, {principal:owner}) as unknown[];
    expect(engagements).toHaveLength(1);
    await Promise.all(clients.map(c=>c.close()));clients.length=0;
    await demo.stop();
    demo = await start();
    const fresh = await connect(ownerToken);
    const restored = await fresh.callTool({name:'crm__pipeline_get_workspace',arguments:{}});
    expect(JSON.stringify(restored)).toContain(lead.id);
  } finally { await Promise.all(clients.map(c=>c.close())); await demo.stop(); }
});
