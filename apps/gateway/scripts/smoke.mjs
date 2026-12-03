import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startDemo } from '../dist/src/runtime.js';
import { openRuntimeStorage } from '../dist/src/storage.js';
import { readConfig } from '../dist/src/config.js';
const env = parseEnv(await readFile(new URL('../.env', import.meta.url),'utf8'));
let runtime;
let client;
try {
  let url = process.argv[2];
  if (!url) {
    const config=readConfig({...env,PORT:'0'});
    const apps=[];
    for (const [name,database] of [['kanban',config.kanbanUrl],['crm',config.crmUrl]]) {
      const {default:definition}=await import(new URL(`../../${name}/dist/embody.config.js`,import.meta.url).href);
      apps.push({definition,storage:await openRuntimeStorage(database,`embody_${name}`,fileURLToPath(new URL('../supabase-ca.crt',import.meta.url)))});
    }
    runtime=await startDemo({...config,apps,host:'127.0.0.1'});url=runtime.url;
  }
  if ((await fetch(`${url}/api/catalog`)).status !== 401) throw new Error('Unauthenticated catalog was not denied');
  if ((await fetch(`${url}/__inspector`)).status !== 404) throw new Error('Inspector unexpectedly accessible');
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
  console.log('Smoke verification passed; no business records created.');
} catch(error) {
  console.error(`Smoke failed: ${error.message}`);process.exitCode=1;
} finally {await client?.close();await runtime?.stop();}
