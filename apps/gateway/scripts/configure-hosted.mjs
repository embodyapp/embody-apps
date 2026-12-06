// Hosted-profile provisioning, run by the owner from the repo root after building the gateway.
// Each step is separate so it can be reviewed and run on its own; none prints a secret value.
//
//   node apps/gateway/scripts/configure-hosted.mjs platform     # schema, roles, tables, grants
//   node apps/gateway/scripts/configure-hosted.mjs credentials  # workspace + owner/agent/console tokens
//   node apps/gateway/scripts/configure-hosted.mjs rename-org   # move app rows from 'demo' to the workspace id
//   node apps/gateway/scripts/configure-hosted.mjs admin-database    # embody_admin schema and roles (Admin's own data)
//   node apps/gateway/scripts/configure-hosted.mjs admin-credential  # ADMIN_CONSOLE_TOKEN: a person operating Admin, Kanban, CRM
//   node apps/gateway/scripts/configure-hosted.mjs smoke-workspace <kanban URL> <crm URL>
//       # ws_cutover01: owner/agent tokens like the demo's, and Kanban/CRM pointing at the given
//       # HTTPS services (staged releases), to smoke a gateway revision that has no traffic yet
//
// Reads the admin connection from the root ignored .env (same fields as configure.mjs) and keeps
// generated values in ignored apps/gateway/.env (mode 0600). ROOT_ENV_FILE and GATEWAY_ENV_FILE
// point at those files in another checkout (e.g. the one the hosted profile was set up from).
import { parseEnv } from 'node:util';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { credentialHash, newCredential } from '@embody/gateway';
import { DEMO_APPS, openPlatformStore, provisionPlatform, renameOrg } from '../dist/src/platform.js';
import { provisionDatabase } from '../dist/src/provision.js';

const step = process.argv[2];
if (!['platform', 'credentials', 'rename-org', 'admin-database', 'admin-credential', 'smoke-workspace'].includes(step ?? '')) {
  console.error('Usage: configure-hosted.mjs platform | credentials | rename-org | admin-database | admin-credential | smoke-workspace <kanban URL> <crm URL>');
  process.exit(2);
}
const workspaceId = process.env.DEMO_WORKSPACE_ID ?? 'ws_demo0001';
const legacyOrg = 'demo';
const rootEnv = parseEnv(await readFile(process.env.ROOT_ENV_FILE ?? new URL('../../../.env', import.meta.url), 'utf8'));
const output = process.env.GATEWAY_ENV_FILE ?? new URL('../.env', import.meta.url);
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

const ownerScopes = ['kanban:*', 'crm:*', 'tracker:*', 'relationships:*', 'pipeline:*', 'workspace:*', 'sales:*', 'success:*'];
const safe = { kanban: ['tracker.getBoard', 'tracker.getWorkspace', 'tracker.getTaskContext', 'tracker.getCard', 'tracker.createBoard', 'tracker.prepareBoard', 'tracker.createCard', 'tracker.moveCard', 'tracker.moveTask', 'tracker.addComment', 'tracker.task.get', 'tracker.task.list', 'tracker.project.get', 'tracker.project.list', 'tracker.comment.get', 'tracker.comment.list'], crm: ['pipeline.getWorkspace', 'pipeline.quickAdd', 'pipeline.saveLead', 'workspace.getWorkbench', 'relationships.account.get', 'relationships.account.list', 'relationships.contact.get', 'relationships.contact.list', 'relationships.activity.get', 'relationships.activity.list'] };
const agentScopes = Object.entries(safe).flatMap(([app, targets]) => targets.flatMap(target => [`${app}:${target}`, target.replaceAll('.', ':')]));
const runtimeUrl = (role, password) => {
  const url = new URL(base);
  // Supavisor custom-role logins retain the project reference suffix.
  const original = decodeURIComponent(base.username);
  const suffix = original.includes('.') ? '.' + original.split('.').slice(1).join('.') : '';
  url.username = `${role}${suffix}`; url.password = password;
  return url.toString();
};

if (step === 'credentials') {
  if (!env.PLATFORM_DATABASE_URL) throw new Error('Run the platform step first');
  const store = await openPlatformStore(env.PLATFORM_DATABASE_URL, local ? undefined : caFile);
  try {
    if (!(await store.snapshot(workspaceId))) await store.createWorkspace(workspaceId);
    const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const apps = Object.values(DEMO_APPS);
    const grants = (...roles) => apps.flatMap(appId => roles.map(role => ({ workspaceId, appId, role })));
    const wanted = [
      ['DEMO_OWNER_TOKEN', 'demo-owner', 'human', grants('app-caller', 'operator'), ownerScopes],
      ['DEMO_AGENT_TOKEN', 'codex-demo', 'agent', grants('app-caller'), agentScopes],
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

if (step === 'admin-database') {
  // Admin's own entities (drafts, deployments, publish targets) in their own schema and roles.
  const password = env.ADMIN_DATABASE_PASSWORD ?? randomBytes(32).toString('hex');
  await save({ ADMIN_DATABASE_URL: runtimeUrl('embody_admin_runtime', password), ADMIN_DATABASE_PASSWORD: password });
  await provisionDatabase(admin, { admin: password });
  console.log('Schema embody_admin ready; runtime role has table DML only. No secret values printed.');
}

if (step === 'admin-credential') {
  if (!env.PLATFORM_DATABASE_URL) throw new Error('Run the platform step first');
  const { ADMIN_SCOPES } = await import('@embody-apps/admin');
  const store = await openPlatformStore(env.PLATFORM_DATABASE_URL, local ? undefined : caFile);
  try {
    const existing = env.ADMIN_CONSOLE_TOKEN && await store.credential(workspaceId, credentialHash(env.ADMIN_CONSOLE_TOKEN));
    if (existing && !existing.revoked && Date.parse(existing.expiresAt) > Date.now()) console.log('ADMIN_CONSOLE_TOKEN is still valid');
    else {
      // A person who operates Admin (publish, versions) and releases Kanban and CRM. The demo owner
      // and agent get no Admin grant, so their MCP tool lists don't change.
      const { token, credential } = newCredential({ workspaceId, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        grants: Object.values(DEMO_APPS).flatMap(appId => ['app-caller', 'operator'].map(role => ({ workspaceId, appId, role }))),
        principal: { orgId: workspaceId, actorId: 'admin-operator', actorType: 'human', roles: ['owner'], scopes: [...ownerScopes, ...ADMIN_SCOPES] } });
      await store.putCredential(credential, null);
      await save({ ADMIN_CONSOLE_TOKEN: token });
      console.log('Issued ADMIN_CONSOLE_TOKEN (30 days) into the ignored env file; not printed.');
    }
  } finally { await store.close(); }
}

if (step === 'smoke-workspace') {
  const [kanbanUrl, crmUrl] = process.argv.slice(3);
  for (const url of [kanbanUrl, crmUrl]) if (!/^https:\/\/[a-z0-9-]+\.[a-z0-9.-]+$/.test(url ?? '')) throw new Error('Pass the Kanban and CRM service URLs (https://…)');
  if (!env.PLATFORM_DATABASE_URL) throw new Error('Run the platform step first');
  const smokeWorkspace = 'ws_cutover01';
  const { Kernel } = await import('@embody/core');
  const { compileHostPresentation } = await import('@embody/host');
  const { SqliteStorage } = await import('@embody/storage');
  // The manifest each image serves is compiled from the same source as the local build.
  const manifestOf = async name => {
    const { default: definition } = await import(new URL(`../../${name}/dist/embody.config.js`, import.meta.url).href);
    const storage = new SqliteStorage({ filename: ':memory:' });
    await storage.ensureSchema();
    const kernel = new Kernel({ plugins: definition.plugins, storage });
    try { await kernel.boot(); return { version: definition.version, manifest: compileHostPresentation(definition, kernel.manifest).manifest }; }
    finally { await kernel.stop(); }
  };
  const store = await openPlatformStore(env.PLATFORM_DATABASE_URL, local ? undefined : caFile, { allowPrivateEndpoints: false });
  try {
    if (!(await store.snapshot(smokeWorkspace))) await store.createWorkspace(smokeWorkspace);
    for (const [name, endpoint] of [['kanban', kanbanUrl], ['crm', crmUrl]]) {
      const { version, manifest } = await manifestOf(name);
      const current = (await store.snapshot(smokeWorkspace)).apps.find(a => a.appId === DEMO_APPS[name]) ?? null;
      await store.putApp({ workspaceId: smokeWorkspace, appId: DEMO_APPS[name], activeRelease: 'rel_cutover0001', state: 'ready',
        registration: { protocolVersion: 1, appId: name, version, endpoint, healthCheckUrl: `${endpoint}/health`, manifest } }, current?.revision ?? null);
    }
    const expiresAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const grants = (...roles) => [DEMO_APPS.kanban, DEMO_APPS.crm].flatMap(appId => roles.map(role => ({ workspaceId: smokeWorkspace, appId, role })));
    const issued = {};
    for (const [key, actorId, actorType, credentialGrants, scopes] of [
      ['SMOKE_OWNER_TOKEN', 'cutover-owner', 'human', grants('app-caller', 'operator'), ownerScopes],
      ['SMOKE_AGENT_TOKEN', 'cutover-agent', 'agent', grants('app-caller'), agentScopes]]) {
      const { token, credential } = newCredential({ workspaceId: smokeWorkspace, expiresAt, grants: credentialGrants,
        principal: { orgId: smokeWorkspace, actorId, actorType, roles: actorId === 'cutover-owner' ? ['owner'] : [], scopes } });
      await store.putCredential(credential, null);
      issued[key] = token;
    }
    // A separate env file smoke.mjs can read (GATEWAY_ENV_FILE), so the demo tokens stay untouched.
    const smokeFile = `${typeof output === 'string' ? output : output.pathname}.cutover`;
    await writeFile(smokeFile, `DEMO_OWNER_TOKEN='${issued.SMOKE_OWNER_TOKEN}'\nDEMO_AGENT_TOKEN='${issued.SMOKE_AGENT_TOKEN}'\nDEMO_WORKSPACE_ID='${smokeWorkspace}'\n`, { mode: 0o600 });
    await chmod(smokeFile, 0o600);
    console.log(`Workspace ${smokeWorkspace}: Kanban and CRM registered at the given services; smoke tokens (2 days) in ${smokeFile}; none printed.`);
  } finally { await store.close(); }
}
