// The hosted layout on this machine: the gateway, Kanban, CRM and Admin as four separate processes
// (as four Cloud Run services), on a disposable loopback PostgreSQL. For testing only.
//   node apps/gateway/scripts/split-stack.mjs postgresql://postgres:pw@127.0.0.1:55432/postgres [--check]
// Provisions the app and platform schemas with their roles, issues owner/agent/admin tokens into
// $SPLIT_ENV_FILE (default .embody/split.env, mode 0600), starts the four processes and registers
// the apps' loopback endpoints (read from each app's /embody/manifest). --check runs smoke.mjs
// (with --won-deal) and an Admin call through the gateway, then stops everything.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { issueGatewayToken, newCredential } from '@embody/gateway';
import { appKey, appKeyBytes } from '@embody-apps/platform';
import { ADMIN_SCOPES } from '@embody-apps/admin';
import { provisionDatabase } from '../dist/src/provision.js';
import { DEMO_APPS, openPlatformStore, provisionPlatform } from '../dist/src/platform.js';

const adminUrl = process.argv[2];
const check = process.argv.includes('--check');
if (!adminUrl || !['127.0.0.1', 'localhost'].includes(new URL(adminUrl).hostname)) throw new Error('Pass a disposable loopback PostgreSQL admin URL');
const workspaceId = 'ws_demo0001';
const admin = { connectionString: adminUrl, ssl: false };
const reset = new Pool(admin);
try { await reset.query('DROP SCHEMA IF EXISTS embody_kanban CASCADE; DROP SCHEMA IF EXISTS embody_crm CASCADE; DROP SCHEMA IF EXISTS embody_admin CASCADE; DROP SCHEMA IF EXISTS embody_platform CASCADE'); }
finally { await reset.end(); }
const passwords = { kanban: randomBytes(12).toString('hex'), crm: randomBytes(12).toString('hex'), admin: randomBytes(12).toString('hex') };
await provisionDatabase(admin, passwords);
const platformPassword = randomBytes(12).toString('hex');
await provisionPlatform(admin, platformPassword);
// Roles outlive a dropped schema on this disposable database: give them this run's passwords.
const roles = new Pool(admin);
try {
  for (const [role, password] of [...Object.entries(passwords).map(([n, p]) => [`embody_${n}_runtime`, p]), ['embody_platform_runtime', platformPassword]])
    await roles.query(`ALTER ROLE "${role}" PASSWORD '${password}'`);
} finally { await roles.end(); }
const roleUrl = (role, password) => { const u = new URL(adminUrl); u.username = role; u.password = password; return u.toString(); };
const platformUrl = roleUrl('embody_platform_runtime', platformPassword);
const gatewayKey = randomBytes(32).toString('hex');

// Workspace and tokens, as configure-hosted.mjs issues them.
const store = await openPlatformStore(platformUrl, undefined, { allowPrivateEndpoints: true });
await store.createWorkspace(workspaceId);
const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
const apps = Object.values(DEMO_APPS);
const grants = (ids, ...roles) => ids.flatMap(appId => roles.map(role => ({ workspaceId, appId, role })));
const ownerScopes = ['kanban:*', 'crm:*', 'tracker:*', 'relationships:*', 'pipeline:*', 'workspace:*', 'sales:*', 'success:*'];
const safe = { kanban: ['tracker.getBoard', 'tracker.getWorkspace', 'tracker.getTaskContext', 'tracker.getCard', 'tracker.createBoard', 'tracker.prepareBoard', 'tracker.createCard', 'tracker.moveCard', 'tracker.moveTask', 'tracker.addComment', 'tracker.task.get', 'tracker.task.list', 'tracker.project.get', 'tracker.project.list', 'tracker.comment.get', 'tracker.comment.list'], crm: ['pipeline.getWorkspace', 'pipeline.quickAdd', 'pipeline.saveLead', 'workspace.getWorkbench', 'relationships.account.get', 'relationships.account.list', 'relationships.contact.get', 'relationships.contact.list', 'relationships.activity.get', 'relationships.activity.list'] };
const agentScopes = Object.entries(safe).flatMap(([app, targets]) => targets.flatMap(target => [`${app}:${target}`, target.replaceAll('.', ':')]));
const tokens = {};
for (const [key, actorId, actorType, credentialGrants, scopes, roles] of [
  // The demo owner and agent: Kanban and CRM only (as on the hosted workspace).
  ['DEMO_OWNER_TOKEN', 'demo-owner', 'human', grants([DEMO_APPS.kanban, DEMO_APPS.crm], 'app-caller', 'operator'), ownerScopes, ['owner']],
  ['DEMO_AGENT_TOKEN', 'codex-demo', 'agent', grants([DEMO_APPS.kanban, DEMO_APPS.crm], 'app-caller'), agentScopes, []],
  // Admin's operator: Admin plus operator on Kanban and CRM (to release their images).
  ['ADMIN_CONSOLE_TOKEN', 'admin-console', 'human', grants(apps, 'app-caller', 'operator'), [...ownerScopes, ...ADMIN_SCOPES], ['owner']],
]) {
  const { token, credential } = newCredential({ workspaceId, expiresAt, grants: credentialGrants,
    principal: { orgId: workspaceId, actorId, actorType, roles, scopes } });
  await store.putCredential(credential, null);
  tokens[key] = token;
}
const envFile = process.env.SPLIT_ENV_FILE ?? fileURLToPath(new URL('../.embody/split.env', import.meta.url));
await mkdir(new URL('../.embody/', import.meta.url), { recursive: true });

// Four processes. Each app holds only its own key; Admin also holds the gateway key (Publish).
const children = [];
const server = fileURLToPath(new URL('../dist/src/app-server.js', import.meta.url));
const ports = { kanban: 28081, crm: 28082, admin: 28083, gateway: 28080 };
const start = (label, script, env) => {
  const child = spawn(process.execPath, [script], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', chunk => { for (const line of String(chunk).split('\n')) if (line.trim() && !line.startsWith('{')) console.log(`[${label}] ${line}`); });
  child.stderr.on('data', chunk => process.stderr.write(`[${label}] ${chunk}`));
  children.push(child);
  return child;
};
for (const name of ['kanban', 'crm', 'admin']) {
  start(name, server, { EMBODY_APP: name, PORT: String(ports[name]), GATEWAY_JWT_ISSUER: 'embody-demo',
    GATEWAY_JWT_SECRET: appKey(Buffer.from(gatewayKey), name), DATABASE_URL: roleUrl(`embody_${name}_runtime`, passwords[name]),
    DATABASE_SCHEMA: `embody_${name}`,
    ...(name === 'admin' ? { PLATFORM_DATABASE_URL: platformUrl, GATEWAY_SIGNING_KEY: gatewayKey, DEMO_WORKSPACE_ID: workspaceId } : {}) });
}
start('gateway', fileURLToPath(new URL('../dist/src/index.js', import.meta.url)), { PORT: String(ports.gateway),
  DEMO_WORKSPACE_ID: workspaceId, GATEWAY_JWT_SECRET: gatewayKey, PLATFORM_DATABASE_URL: platformUrl, EMBODY_LOCAL_APPS: '1' });
const stop = () => { for (const child of children) child.kill('SIGTERM'); };
process.once('SIGINT', () => { stop(); process.exit(0); });
const ready = async url => {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(url)).ok) return; } catch { /* not yet */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`${url} did not start`);
};
try {
  for (const name of ['kanban', 'crm', 'admin']) await ready(`http://127.0.0.1:${ports[name]}/health`);
  await ready(`http://127.0.0.1:${ports.gateway}/health`);
  // Register each app from what its process serves (as Publish does for image releases).
  for (const name of ['kanban', 'crm', 'admin']) {
    const endpoint = `http://127.0.0.1:${ports[name]}`;
    const bearer = await issueGatewayToken({ orgId: workspaceId, actorId: 'split-stack', actorType: 'system', roles: [], scopes: [] },
      `${name}#manifest`, `m-${name}`, { issuer: 'embody-demo', key: appKeyBytes(Buffer.from(gatewayKey), name), ttlSeconds: 60 });
    const served = await (await fetch(`${endpoint}/embody/manifest`, { headers: { 'x-gateway-auth': `Bearer ${bearer}` } })).json();
    await store.putApp({ workspaceId, appId: DEMO_APPS[name], activeRelease: 'rel_split00001', state: 'ready',
      registration: { protocolVersion: 1, appId: name, version: served.version, endpoint, healthCheckUrl: `${endpoint}/health`, manifest: served.manifest } }, null);
  }
  const url = `http://127.0.0.1:${ports.gateway}/w/${workspaceId}`;
  await writeFile(envFile, Object.entries({ ...tokens, EMBODY_GATEWAY_URL: url, DEMO_WORKSPACE_ID: workspaceId }).map(([k, v]) => `${k}='${v}'`).join('\n') + '\n', { mode: 0o600 });
  console.log(`Split stack ready: ${url} (tokens in ${envFile})`);
  if (check) {
    const smoke = spawnSync(process.execPath, [fileURLToPath(new URL('smoke.mjs', import.meta.url)), url, '--won-deal'],
      { env: { ...process.env, GATEWAY_ENV_FILE: envFile }, stdio: 'inherit' });
    const response = await fetch(`${url}/api/execute/admin/catalog.list`, { method: 'POST',
      headers: { authorization: `Bearer ${tokens.ADMIN_CONSOLE_TOKEN}`, 'content-type': 'application/json' }, body: '{}' });
    const listed = await response.json();
    const names = (listed.apps ?? listed.items ?? []).map(a => a.name ?? a.registration?.appId ?? a.appId);
    console.log(`Admin catalog.list through the gateway: ${response.status} ${JSON.stringify(names)}`);
    // Direct calls without the gateway's token are refused by every app.
    for (const name of ['kanban', 'crm', 'admin']) {
      const direct = await fetch(`http://127.0.0.1:${ports[name]}/execute`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ protocolVersion: 1, target: 'x.y', input: {} }) });
      console.log(`Direct call to ${name} without a gateway token: ${direct.status}`);
    }
    process.exitCode = smoke.status === 0 && response.ok ? 0 : 1;
    stop();
  }
} catch (error) { console.error(error.message); stop(); process.exitCode = 1; }
finally { await store.close(); }
