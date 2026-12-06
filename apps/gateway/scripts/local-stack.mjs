// Local hosted-profile stack: one in-memory workspace gateway with Kanban, CRM and Admin on SQLite.
// Started (and restarted after a code edit is published in Admin) by dev-local.mjs, which also runs
// the Admin web page. The owner token is kept across restarts (private, ignored) and never printed.
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { credentialHash, MemoryGatewayStore, newCredential } from '@embody/gateway';
import { SqliteStorage } from '@embody/storage';
import { spawnSync } from 'node:child_process';
import { ADMIN_SCOPES, createAdminApp, localProvider } from '@embody-apps/admin';
import { readNotes, readSource } from '@embody-apps/admin/code';
import { fileArtifactStore, MemoryReleaseStore, treeDigest } from '@embody-apps/platform';
import { startDemo } from '../dist/src/runtime.js';
import { DEMO_APPS, DEMO_PORTS } from '../dist/src/platform.js';
import { googleIdentityTokens } from '../dist/src/identity.js';

// The admin app's Builder calls Claude from the backend; its key stays in ignored apps/admin/.env.
try { process.loadEnvFile(fileURLToPath(new URL('../../admin/.env', import.meta.url))); } catch { /* optional */ }
const workspaceId = 'ws_local0001';
const gatewayPort = Number(process.env.GATEWAY_PORT ?? 4420);
const dataDir = new URL('../.embody/local/', import.meta.url);
await mkdir(dataDir, { recursive: true });
const store = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
await store.createWorkspace(workspaceId);

const storage = async name => {
  const connection = new SqliteStorage({ filename: fileURLToPath(new URL(`${name}.sqlite`, dataDir)) });
  await connection.ensureSchema();
  return connection;
};
const definition = async name => (await import(new URL(`../../${name}/dist/embody.config.js`, import.meta.url).href)).default;
// A built app's code digest: a new digest is a new release of that app in the release log.
const digest = name => treeDigest(fileURLToPath(new URL(`../../${name}/dist/`, import.meta.url)));
// The release log and artifacts are kept on disk, so versions survive restarts (the catalog doesn't yet).
const releases = new MemoryReleaseStore(fileURLToPath(new URL('releases.json', dataDir)));
const artifacts = fileArtifactStore(fileURLToPath(new URL('blobs/', dataDir)));
// Publish → Local runs each published app in this process behind the same gateway, on its own
// SQLite file under .embody/local/apps/. After a restart they are started again (below).
const local = localProvider({ dataDir: fileURLToPath(new URL('apps/', dataDir)), runner: () => runtime });
// Apps published to Google Cloud verify this gateway's tokens, so its key is kept across restarts
// (private, ignored). Settings → Publish targets can then add a Google Cloud project; gcloud's
// own sign-in deploys there.
const keyFile = new URL('gateway-signing-key', dataDir);
let signing = await readFile(keyFile, 'utf8').then(text => text.trim(), () => '');
if (!/^[a-f0-9]{64}$/.test(signing)) {
  signing = randomBytes(32).toString('hex');
  await writeFile(keyFile, `${signing}\n`, { mode: 0o600 });
}
await chmod(keyFile, 0o600);
const signingKey = Buffer.from(signing);
// Cloud Run apps allow only this gateway's identity to invoke them (no allUsers). Locally that is
// the developer's own gcloud account; EMBODY_GATEWAY_INVOKER overrides it (e.g. serviceAccount:…).
const account = process.env.EMBODY_GATEWAY_INVOKER
  ?? (() => { const out = spawnSync('gcloud', ['config', 'get', 'account'], { encoding: 'utf8' }); return out.status === 0 && out.stdout.trim() ? `user:${out.stdout.trim()}` : null; })();
const identityToken = googleIdentityTokens();
const gcp = { gateway: { issuer: 'embody-demo', key: signingKey, workspaceId }, invokers: account ? [account] : [], identityToken };
// Code apps are editable from Admin (Edit app): the coding agent changes their folder, Publish
// builds and restarts this stack (exit 75; dev-local.mjs starts it again). Each boot keeps every
// app's source by digest, so a version can be rolled back, and turns Admin's publish notes into
// the new release's author and changes.
const root = fileURLToPath(new URL('../../../', import.meta.url));
const codeApps = ['kanban', 'crm', 'admin'].map(name => ({ name, dir: fileURLToPath(new URL(`../../${name}/`, import.meta.url)), pkg: `@embody-apps/${name}` }));
const notesFile = fileURLToPath(new URL('release-notes.json', dataDir));
const notes = await readNotes(notesFile);
let runtime;
const restart = () => { void (async () => {
  try { await runtime?.stop(); for (const app of apps) await app.storage.close(); } finally { process.exit(75); }
})(); };
const kept = async name => (await artifacts.put(JSON.stringify(await readSource(codeApps.find(a => a.name === name).dir)))).digest;
const bundled = async (name, definitionValue) => ({ definition: definitionValue, port: DEMO_PORTS[name], storage: await storage(name),
  digest: await digest(name), source: await kept(name), ...(notes[name] ? { note: notes[name] } : {}) });
const apps = [
  await bundled('kanban', await definition('kanban')),
  await bundled('crm', await definition('crm')),
  await bundled('admin', createAdminApp({ platform: { store, releases, artifacts }, deployTargets: [local], gcp,
    code: { root, apps: codeApps, artifacts, notesFile, restart } })),
];
runtime = await startDemo({ apps, store, workspaceId, signingKey, issuer: 'embody-demo', port: gatewayPort, host: '127.0.0.1',
  releases, source: 'bundled', identityToken });

// The publish notes are now in the release log.
await rm(notesFile, { force: true });

// One local owner: may call and operate every app, including admin. The same token across
// restarts (kept private and ignored), so the web page keeps working when the stack restarts.
const scopes = ['kanban:*', 'crm:*', 'tracker:*', 'relationships:*', 'pipeline:*', 'workspace:*', 'sales:*', 'success:*', ...ADMIN_SCOPES];
const ownerFile = new URL('owner-token.json', dataDir);
let owner = await readFile(ownerFile, 'utf8').then(JSON.parse, () => null);
const fresh = newCredential({ workspaceId, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  grants: Object.values(DEMO_APPS).flatMap(appId => ['app-caller', 'operator'].map(role => ({ workspaceId, appId, role }))),
  principal: { orgId: workspaceId, actorId: 'local-owner', actorType: 'human', roles: ['owner'], scopes } });
if (!owner?.token || !owner?.id) {
  owner = { token: fresh.token, id: fresh.credential.id };
  await writeFile(ownerFile, JSON.stringify(owner), { mode: 0o600 });
}
await chmod(ownerFile, 0o600);
await store.putCredential({ ...fresh.credential, id: owner.id, hash: credentialHash(owner.token) }, null);

const webEnv = new URL('../../admin/web/.env.local', import.meta.url);
// Written only when it changes: the web page's dev server restarts itself on any change to it.
const webConfig = `ADMIN_GATEWAY_URL=${runtime.url}\nADMIN_WORKSPACE=${workspaceId}\nADMIN_TOKEN=${owner.token}\n`;
if (await readFile(webEnv, 'utf8').catch(() => '') !== webConfig) await writeFile(webEnv, webConfig, { mode: 0o600 });
await chmod(webEnv, 0o600);
console.log(`Gateway: ${runtime.workspaceUrl} (MCP: ${runtime.workspaceUrl}/mcp)`);
console.log(`Owner token in ${fileURLToPath(webEnv)} (private; kept across restarts)`);

// Published apps run in this process, so a restart stopped them: start each live one again.
const admin = (target, input = {}) => fetch(`${runtime.workspaceUrl}/api/execute/admin/${target}`, { method: 'POST',
  headers: { authorization: `Bearer ${owner.token}`, 'content-type': 'application/json' }, body: JSON.stringify(input) })
  .then(response => response.json());
for (const deployment of await admin('publish.list').catch(() => [])) {
  if (deployment.status === 'deleted' || deployment.liveVersion === null || (deployment.running && deployment.registered)) continue;
  const started = await admin('publish.resume', { deploymentId: deployment.id }).catch(error => ({ error }));
  console.log(`Started ${deployment.name} v${deployment.liveVersion}${started.error ? ` failed: ${started.error.message ?? started.error}` : ''}`);
}
console.log('Local stack ready');

const stop = async () => { await runtime.stop(); for (const app of apps) await app.storage.close(); process.exit(0); };
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void stop());
