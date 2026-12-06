// Smoke test of a workspace gateway URL (the hosted one, a no-traffic revision's tagged URL, or the
// local split stack), with the owner and agent tokens from GATEWAY_ENV_FILE (default ../.env):
//   node apps/gateway/scripts/smoke.mjs https://<service>/w/ws_demo0001 [--won-deal]
// Read-only unless --won-deal: then it also wins a new opportunity in CRM (owner token) and checks
// that its onboarding handoff exists when the call returns (CRM's outbox runs per request).
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const env = parseEnv(await readFile((process.env.GATEWAY_ENV_FILE ?? new URL('../.env', import.meta.url)),'utf8'));
const url = process.argv[2];
const wonDeal = process.argv.includes('--won-deal');
let client;
const text = result => JSON.parse(result.content?.find(c => c.type === 'text')?.text ?? 'null');
try {
  if (!url || !/^https?:\/\/[^/]+\/w\/ws_[a-z0-9]+$/.test(url)) throw new Error('Pass the workspace URL, e.g. https://<service>/w/ws_demo0001');
  if ((await fetch(`${url}/api/catalog`)).status !== 401) throw new Error('Unauthenticated catalog was not denied');
  // Hosted routes authenticate before routing, so a missing route answers 401 or 404, never 2xx.
  if (![401,404].includes((await fetch(`${url}/__inspector`)).status)) throw new Error('Inspector unexpectedly accessible');
  for (const [label,token] of [['owner',env.DEMO_OWNER_TOKEN],['agent',env.DEMO_AGENT_TOKEN]]) {
    client=new Client({name:'deployment-smoke',version:'1.0.0'}, {capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}}});
    await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
    const {tools}=await client.listTools();
    const results = {};
    for (const name of ['kanban__tracker_get_board','crm__pipeline_get_workspace','kanban__tracker_get_workspace','crm__relationships_account_list']) {
      if (!tools.some(tool=>tool.name===name)) throw new Error(`${label} missing expected tool ${name}`);
      const r=await client.callTool({name,arguments:{}});
      if (r.isError) throw new Error(`${label} tool ${name} failed: ${JSON.stringify(r).slice(0,300)}`);
      results[name] = r;
    }
    for (const uri of ['ui://kanban/board@2.0.0','ui://crm/crm@1.0.0']) {
      if (!(await client.readResource({uri})).contents.length) throw new Error('Missing resource');
    }
    const workspace = results['kanban__tracker_get_workspace'].structuredContent ?? text(results['kanban__tracker_get_workspace']);
    const accounts = results['crm__relationships_account_list'].structuredContent ?? text(results['crm__relationships_account_list']);
    const boards = workspace?.boards?.length ?? workspace?.projects?.length ?? '?';
    const accountCount = accounts?.rows?.length ?? accounts?.items?.length ?? (Array.isArray(accounts) ? accounts.length : '?');
    if (label==='agent') {
      if (tools.some(tool=>tool.name.endsWith('_delete'))) throw new Error('Agent can discover destructive generated actions');
      const denied=await client.callTool({name:'kanban__tracker_project_delete',arguments:{id:'00000000-0000-4000-8000-000000000001'}});
      if (!denied.isError) throw new Error('Agent destructive call was not denied');
    }
    console.log(`${label}: ${tools.length} tools; Kanban/CRM reads and GenUI resources passed; boards ${boards}, CRM accounts ${accountCount}`);
    await client.close();client=undefined;
  }
  if (wonDeal) {
    const call = async (target, input) => {
      const response = await fetch(`${url}/api/execute/crm/${target}`, { method: 'POST',
        headers: { authorization: `Bearer ${env.DEMO_OWNER_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
      const body = await response.json();
      if (!response.ok) throw new Error(`${target}: ${JSON.stringify(body).slice(0, 300)}`);
      return body;
    };
    const stamp = new Date().toISOString().slice(0, 16);
    const account = await call('relationships.account.create', { data: { name: `Smoke check ${stamp}` } });
    const opportunity = await call('sales.opportunity.create', { data: { accountId: account.id, title: 'Smoke check: hosted app',
      useCase: 'Check that a won deal creates its onboarding handoff', ownerId: 'smoke', currency: 'USD',
      nextAction: 'None (deployment smoke check)', nextActionAt: new Date().toISOString() } });
    const contact = await call('relationships.contact.create', { data: { accountId: account.id, name: 'Smoke buyer', email: 'smoke@example.com', role: 'buyer' } });
    await call('sales.opportunity.update', { id: opportunity.id, data: { decisionContactId: contact.id, evaluationGoal: 'Deployment smoke check',
      evaluationEvidence: 'Deployment smoke check', hostingScope: 'Deployment smoke check', region: 'n/a', proposedMonthlyMinor: 1 } });
    await call('sales.moveStage', { id: opportunity.id, expectedStage: 'discovery', stage: 'won', acceptedTermsReference: `smoke:${stamp}` });
    const engagements = await call('success.engagement.list', { filter: { opportunityId: opportunity.id } });
    const rows = engagements.rows ?? engagements.items ?? engagements;
    if (!rows.some(r => (r.data ?? r).opportunityId === opportunity.id)) throw new Error('The won deal has no onboarding handoff');
    console.log(`Won deal: opportunity ${opportunity.id} has its onboarding handoff (account "Smoke check ${stamp}")`);
  }
  console.log(`Smoke verification passed${wonDeal ? '; created one smoke-check account, contact, opportunity and onboarding' : '; no business records created'}.`);
} catch(error) {
  console.error(`Smoke failed: ${error.message}`);process.exitCode=1;
} finally {await client?.close();}
