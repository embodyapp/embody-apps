// Hosted-profile provisioning, run by the owner from the repo root after building the gateway.
// Each step is separate so it can be reviewed and run on its own; none prints a secret value.
//
//   node apps/gateway/scripts/configure-hosted.mjs platform     # schema, roles, tables, grants
//   node apps/gateway/scripts/configure-hosted.mjs credentials  # workspace + owner/agent/console tokens
//   node apps/gateway/scripts/configure-hosted.mjs rename-org   # move app rows from 'demo' to the workspace id
//
// Reads the admin connection from the root ignored .env (same fields as configure.mjs) and keeps
// generated values in ignored apps/gateway/.env (mode 0600).
import { parseEnv } from 'node:util';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { credentialHash, newCredential } from '@embody/gateway';
import { DEMO_APPS, openPlatformStore, provisionPlatform, renameOrg } from '../dist/src/platform.js';

const step = process.argv[2];
if (!['platform', 'credentials', 'rename-org'].includes(step ?? '')) {
  console.error('Usage: configure-hosted.mjs platform | credentials | rename-org');
  process.exit(2);
}
const workspaceId = process.env.DEMO_WORKSPACE_ID ?? 'ws_demo0001';
const legacyOrg = 'demo';
const rootEnv = parseEnv(await readFile(new URL('../../../.env', import.meta.url), 'utf8'));
const output = new URL('../.env', import.meta.url);
let env = {};
try { env = parseEnv(await readFile(output, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
const caFile = new URL('../supabase-ca.crt', import.meta.url).pathname;

const base = rootEnv.DATABASE_URL ? new URL(rootEnv.DATABASE_URL) : new URL('postgresql://localhost/postgres');
if (!rootEnv.DATABASE_URL) {
  for (const key of ['host', 'port', 'database', 'user', 'SUPABASE_PASSWORD']) if (!rootEnv[key]) throw new Error(`Root .env requires ${key}`);
  base.hostname = rootEnv.host; base.port = rootEnv.port; base.pathname = '/' + rootEnv.database;
  base.username = rootEnv.user; base.password = rootEnv.SUPABASE_PASSWORD;
}
const local = ['127.0.0.1', 'localhost'].includes(base.hostname);
const admin = { connectionString: base.toString(), connectionTimeoutMillis: 15_000,
  ssl: local ? false : { rejectUnauthorized: true, ca: await readFile(caFile, 'utf8') } };

async function save(changes, remove = []) {
  env = { ...env, ...changes };
  for (const key of remove) delete env[key];
  await writeFile(output, Object.entries(env).map(([k, v]) => {
    if (String(v).includes("'")) throw new Error('Environment value contains an unsupported quote');
    return `${k}='${v}'`;
  }).join('\n') + '\n', { mode: 0o600 });
  await chmod(output, 0o600);
}

if (step === 'platform') {
  const password = env.PLATFORM_DATABASE_PASSWORD ?? randomBytes(32).toString('hex');
  const url = new URL(base);
  // Supavisor custom-role logins retain the project reference suffix.
  const original = decodeURIComponent(base.username);
  const suffix = original.includes('.') ? '.' + original.split('.').slice(1).join('.') : '';
  url.username = `embody_platform_runtime${suffix}`; url.password = password;
  // Persist before provisioning so an interrupted run can resume with the same password.
  await save({ PLATFORM_DATABASE_URL: url.toString(), PLATFORM_DATABASE_PASSWORD: password, DEMO_WORKSPACE_ID: workspaceId });
  await provisionPlatform(admin, password);
  console.log('Platform schema embody_platform ready; runtime role has table DML only. No secret values printed.');
}

if (step === 'credentials') {
  if (!env.PLATFORM_DATABASE_URL) throw new Error('Run the platform step first');
  const store = await openPlatformStore(env.PLATFORM_DATABASE_URL, local ? undefined : caFile);
  try {
    if (!(await store.snapshot(workspaceId))) await store.createWorkspace(workspaceId);
    const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const apps = Object.values(DEMO_APPS);
    const grants = (...roles) => apps.flatMap(appId => roles.map(role => ({ workspaceId, appId, role })));
    const ownerScopes = ['kanban:*', 'crm:*', 'tracker:*', 'relationships:*', 'pipeline:*', 'workspace:*', 'sales:*', 'success:*'];
    const safe = { kanban: ['tracker.getBoard', 'tracker.getWorkspace', 'tracker.getTaskContext', 'tracker.getCard', 'tracker.createBoard', 'tracker.prepareBoard', 'tracker.createCard', 'tracker.moveCard', 'tracker.moveTask', 'tracker.addComment', 'tracker.task.get', 'tracker.task.list', 'tracker.project.get', 'tracker.project.list', 'tracker.comment.get', 'tracker.comment.list'], crm: ['pipeline.getWorkspace', 'pipeline.quickAdd', 'pipeline.saveLead', 'workspace.getWorkbench', 'relationships.account.get', 'relationships.account.list', 'relationships.contact.get', 'relationships.contact.list', 'relationships.activity.get', 'relationships.activity.list'] };
    const agentScopes = Object.entries(safe).flatMap(([app, targets]) => targets.flatMap(target => [`${app}:${target}`, target.replaceAll('.', ':')]));
    const wanted = [
      ['DEMO_OWNER_TOKEN', 'demo-owner', 'human', grants('app-caller', 'operator'), ownerScopes],
      ['DEMO_AGENT_TOKEN', 'codex-demo', 'agent', grants('app-caller'), agentScopes],
      ['DEMO_CONSOLE_TOKEN', 'admin-console', 'human', grants('operator'), ownerScopes],
    ];
    const issued = {};
    for (const [key, actorId, actorType, credentialGrants, scopes] of wanted) {
      const existing = env[key] && await store.credential(workspaceId, credentialHash(env[key]));
      if (existing && !existing.revoked && Date.parse(existing.expiresAt) > Date.now()) continue;
      const { token, credential } = newCredential({ workspaceId, expiresAt, grants: credentialGrants,
        principal: { orgId: workspaceId, actorId, actorType, roles: actorId === 'demo-owner' ? ['owner'] : [], scopes } });
      await store.putCredential(credential, null);
      issued[key] = token;
    }
    // The old env-held credential list and org id are replaced by the platform store.
    await save(issued, ['GATEWAY_CREDENTIALS_JSON', 'DEMO_ORG_ID']);
    console.log(`Workspace ${workspaceId}: ${Object.keys(issued).length ? `issued ${Object.keys(issued).join(', ')}` : 'all credentials still valid'}. Tokens saved to ignored apps/gateway/.env; none printed.`);
  } finally { await store.close(); }
}

if (step === 'rename-org') {
  const report = await renameOrg(admin, legacyOrg, workspaceId);
  console.log(`Moved rows from org '${legacyOrg}' to '${workspaceId}':`);
  for (const [schema, tables] of Object.entries(report))
    for (const [table, count] of Object.entries(tables)) console.log(`  ${schema}.${table}: ${count}`);
}
