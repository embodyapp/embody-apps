import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startDemo } from '../dist/src/runtime.js';
import { openRuntimeStorage } from '../dist/src/storage.js';
import { readConfig } from '../dist/src/config.js';
import { DEMO_PORTS, openPlatformStore } from '../dist/src/platform.js';
const env = parseEnv(await readFile(new URL('../.env', import.meta.url),'utf8'));
let runtime;
let store;
let client;
try {
  // Optional argument: the deployed workspace URL, e.g. https://<service>/w/ws_demo0001
  let url = process.argv[2];
  if (!url) {
    const config=readConfig({...env,PORT:'0'});
    const ca=fileURLToPath(new URL('../supabase-ca.crt',import.meta.url));
    store=await openPlatformStore(config.platformUrl,ca);
    const apps=[];
    for (const [name,database] of [['kanban',config.kanbanUrl],['crm',config.crmUrl]]) {
      const {default:definition}=await import(new URL(`../../${name}/dist/embody.config.js`,import.meta.url).href);
      apps.push({definition,port:DEMO_PORTS[name],storage:await openRuntimeStorage(database,`embody_${name}`,ca)});
    }
    runtime=await startDemo({...config,store,apps,host:'127.0.0.1'});url=runtime.workspaceUrl;
  }
  if ((await fetch(`${url}/api/catalog`)).status !== 401) throw new Error('Unauthenticated catalog was not denied');
  // Hosted routes authenticate before routing, so a missing route answers 401 or 404, never 2xx.
  if (![401,404].includes((await fetch(`${url}/__inspector`)).status)) throw new Error('Inspector unexpectedly accessible');
  for (const [label,token] of [['owner',env.DEMO_OWNER_TOKEN],['agent',env.DEMO_AGENT_TOKEN]]) {
    client=new Client({name:'deployment-smoke',version:'1.0.0'}, {capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}}});
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    const {tools}=await client.listTools();
    for (const name of ['kanban__tracker_get_board','crm__pipeline_get_workspace']) {
      if (!tools.some(tool=>tool.name===name)) throw new Error(`${label} missing expected tool ${name}`);
      const r=await client.callTool({name,arguments:{}});
      if (r.isError) throw new Error(`${label} tool ${name} failed: ${JSON.stringify(r)}`);
    }
    for (const uri of ['ui://kanban/board@2.0.0','ui://crm/crm@1.0.0']) {
      if (!(await client.readResource({uri})).contents.length) throw new Error('Missing resource');
    }
    if (label==='agent') {
      if (tools.some(tool=>tool.name.endsWith('_delete'))) throw new Error('Agent can discover destructive generated actions');
      const denied=await client.callTool({name:'kanban__tracker_project_delete',arguments:{id:'00000000-0000-4000-8000-000000000001'}});
      if (!denied.isError) throw new Error('Agent destructive call was not denied');
    }
    console.log(`${label}: MCP catalogs, Kanban/CRM reads and GenUI resources passed (${tools.length} tools)`);
    await client.close();client=undefined;
  }
  if (env.DEMO_CONSOLE_TOKEN) {
    const response=await fetch(`${url}/api/admin/apps`,{headers:{Authorization:`Bearer ${env.DEMO_CONSOLE_TOKEN}`}});
    const body=await response.json();
    if (!response.ok || body.apps?.length!==2) throw new Error(`Admin console listing failed (${response.status})`);
    console.log(`console: admin listing passed (${body.apps.map(app=>`${app.name}=${app.state}`).join(', ')})`);
  }
  console.log('Smoke verification passed; no business records created.');
} catch(error) {
  console.error(`Smoke failed: ${error.message}`);process.exitCode=1;
} finally {await client?.close();await runtime?.stop();await store?.close();}
