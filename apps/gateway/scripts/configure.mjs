// Read the owner-provided admin connection without logging any credentials.
import { parseEnv } from 'node:util';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { hashApiKey } from '@embody/gateway';
import { provisionDatabase } from '../dist/src/provision.js';
const rootEnv = parseEnv(await readFile(new URL('../../../.env', import.meta.url), 'utf8'));
const output = new URL('../.env', import.meta.url);
let prior = {};
try { prior = parseEnv(await readFile(output, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const base = rootEnv.DATABASE_URL ? new URL(rootEnv.DATABASE_URL) : new URL('postgresql://localhost/postgres');
if (!rootEnv.DATABASE_URL) {
  for (const key of ['host', 'port', 'database', 'user', 'SUPABASE_PASSWORD']) if (!rootEnv[key]) throw new Error(`Root .env requires ${key}`);
  base.hostname = rootEnv.host; base.port = rootEnv.port; base.pathname = '/' + rootEnv.database;
  base.username = rootEnv.user; base.password = rootEnv.SUPABASE_PASSWORD;
}
const local = ['127.0.0.1','localhost'].includes(base.hostname);
const config = { connectionString: base.toString(), ssl: local ? false : {
  rejectUnauthorized: true, ca: await readFile(new URL('../supabase-ca.crt', import.meta.url), 'utf8'),
}, connectionTimeoutMillis: 15_000 };
const passwords = Object.fromEntries(['kanban','crm'].map(name => [name, prior[`${name.toUpperCase()}_DATABASE_PASSWORD`] ?? randomBytes(32).toString('hex')]));
const owner = prior.DEMO_OWNER_TOKEN ?? randomBytes(32).toString('hex');
const agent = prior.DEMO_AGENT_TOKEN ?? randomBytes(32).toString('hex');
const signing = prior.GATEWAY_JWT_SECRET ?? randomBytes(32).toString('hex');
const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
const ownerScopes = ['kanban:*','crm:*','tracker:*','relationships:*','pipeline:*','workspace:*','sales:*','success:*'];
const safe = { kanban: ['tracker.getBoard','tracker.getWorkspace','tracker.getTaskContext','tracker.getCard','tracker.createBoard','tracker.prepareBoard','tracker.createCard','tracker.moveCard','tracker.moveTask','tracker.addComment','tracker.task.get','tracker.task.list','tracker.project.get','tracker.project.list','tracker.comment.get','tracker.comment.list'], crm: ['pipeline.getWorkspace','pipeline.quickAdd','pipeline.saveLead','workspace.getWorkbench','relationships.account.get','relationships.account.list','relationships.contact.get','relationships.contact.list','relationships.activity.get','relationships.activity.list'] };
const agentScopes = Object.entries(safe).flatMap(([app, targets]) => targets.flatMap(target => [`${app}:${target}`,target.replaceAll('.',':')]));
const records = [{ id:'demo-owner',hash:hashApiKey(owner),expiresAt,principal:{orgId:'demo',actorId:'demo-owner',actorType:'human',roles:['owner'],scopes:ownerScopes}}, {id:'codex-demo',hash:hashApiKey(agent),expiresAt,principal:{orgId:'demo',actorId:'codex-demo',actorType:'agent',roles:[],scopes:agentScopes}}];
const variables = { DEMO_ORG_ID:'demo', PORT:'8080', GATEWAY_JWT_SECRET:signing, GATEWAY_CREDENTIALS_JSON:JSON.stringify(records), DEMO_OWNER_TOKEN:owner, DEMO_AGENT_TOKEN:agent };
for (const name of ['kanban','crm']) {
  const url = new URL(base);
  // Supavisor custom-role logins retain the project reference suffix.
  const original = decodeURIComponent(base.username);
  const suffix = original.includes('.') ? '.' + original.split('.').slice(1).join('.') : '';
  url.username = `embody_${name}_runtime${suffix}`; url.password = passwords[name];
  variables[`${name.toUpperCase()}_DATABASE_URL`] = url.toString();
  variables[`${name.toUpperCase()}_DATABASE_PASSWORD`] = passwords[name];
}
// Persist generated credentials before provisioning so an interrupted run can resume.
await writeFile(output, Object.entries(variables).map(([k,v]) => {
  if (v.includes("'")) throw new Error('Generated environment value contains an unsupported quote');
  return `${k}='${v}'`;
}).join('\n') + '\n', {mode:0o600});
await chmod(output, 0o600);
try { await provisionDatabase(config, passwords); }
catch (error) { console.error(`Database provisioning failed (${error.code ?? 'configuration/connection error'}). Credentials were retained locally; no secret values printed.`); process.exitCode=1; }
if (!process.exitCode) console.log('Provisioned isolated demo schemas and app roles. Credentials saved to ignored apps/gateway/.env; no secret values printed.');
