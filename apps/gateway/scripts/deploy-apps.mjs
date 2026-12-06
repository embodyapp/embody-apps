// The hosted apps as their own Cloud Run services, next to the gateway (one service per app, min 0).
// Reads GATEWAY_ENV_FILE (default ../.env) and the image digests from release-images.mjs.
//
//   node apps/gateway/scripts/deploy-apps.mjs admin [image]       # Admin's own service + its catalog entry
//   node apps/gateway/scripts/deploy-apps.mjs stage kanban|crm [image]
//       # an image release through Admin's Publish (publish.deployImage, activate: false): the new
//       # service runs and answers /health; the catalog still points at the current Kanban/CRM
//   node apps/gateway/scripts/deploy-apps.mjs activate kanban|crm # switch the catalog to the staged release
//   node apps/gateway/scripts/deploy-apps.mjs status
//
// Admin is the control plane, so it is not released through its own Publish: its rollback is a
// Cloud Run revision rollback of `embody-admin` (see docs). Kanban and CRM keep their catalog ids
// (app_kanban0001, app_crm00001), grants and data; their database URLs move from the gateway's
// secret into secrets of their own (embody-<app id>-database-url), which only app services read.
import { parseEnv } from 'node:util';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stableStringify } from '@embody/core';
import { issueGatewayToken } from '@embody/gateway';
import { appendRelease, appKey, appKeyBytes, markLive, sha256 } from '@embody-apps/platform';
import { DEMO_APPS, openPlatformExtras, openPlatformStore } from '../dist/src/platform.js';

const project = 'embody-cloud';
const region = 'europe-north1';
const gatewayIdentity = `serviceAccount:embody-demo-run@${project}.iam.gserviceaccount.com`;
const deployer = `embody-deployer@${project}.iam.gserviceaccount.com`;
const runtimeAccount = `embody-app-runtime@${project}.iam.gserviceaccount.com`;
const adminService = 'embody-admin';
// Not `embody-*`: published apps' runtime identity may read every embody-* secret, and this one
// holds the gateway's key. Only the deployer (Admin's identity) reads it.
const adminSecret = 'control-admin-runtime';
const [command, name, imageArgument] = process.argv.slice(2);
const envFile = process.env.GATEWAY_ENV_FILE ?? fileURLToPath(new URL('../.env', import.meta.url));
const env = parseEnv(await readFile(envFile, 'utf8'));
const images = JSON.parse(await readFile(new URL('../.embody/images.json', import.meta.url), 'utf8').catch(() => '{}'));
const caFile = fileURLToPath(new URL('../supabase-ca.crt', import.meta.url));
const workspaceId = env.DEMO_WORKSPACE_ID ?? 'ws_demo0001';
const imageRef = /^europe-north1-docker\.pkg\.dev\/embody-cloud\/embody\/[a-z0-9-]+@sha256:[a-f0-9]{64}$/;

function gcloud(args, optional = false) {
  const result = spawnSync('gcloud', [...args, `--project=${project}`, '--quiet'], { encoding: 'utf8' });
  if (result.status !== 0 && !optional) throw new Error(`gcloud ${args.slice(0, 3).join(' ')} failed: ${result.stderr}`);
  return result;
}
const exists = args => {
  const result = gcloud(args, true);
  if (result.status === 0) return true;
  if (!/NOT_FOUND|not found|does not exist/i.test(result.stderr)) throw new Error('GCP resource inspection failed; refusing to assume resource is missing');
  return false;
};
/** Adds a secret version when the value changed; returns the version to pin. */
async function putSecret(id, value, labels = '') {
  if (!exists(['secrets', 'describe', id])) gcloud(['secrets', 'create', id, '--replication-policy=automatic', ...(labels ? [`--labels=${labels}`] : [])]);
  const current = gcloud(['secrets', 'versions', 'access', 'latest', `--secret=${id}`], true);
  if (current.status === 0 && current.stdout === value) return gcloud(['secrets', 'versions', 'list', id, '--limit=1', '--sort-by=~createTime', '--format=value(name)']).stdout.trim().split('/').at(-1);
  const dir = await mkdtemp(join(tmpdir(), 'embody-secret-'));
  try {
    const file = join(dir, 'value');
    await writeFile(file, value, { mode: 0o600 });
    return gcloud(['secrets', 'versions', 'add', id, `--data-file=${file}`, '--format=value(name)']).stdout.trim().split('/').at(-1);
  } finally { await rm(dir, { recursive: true, force: true }); }
}
const required = key => { if (!env[key]) throw new Error(`Missing ${key} in ${envFile}`); return env[key]; };
/** An Admin action through the hosted gateway, as the person in ADMIN_CONSOLE_TOKEN. */
async function admin(target, input = {}) {
  const response = await fetch(`${required('EMBODY_GATEWAY_URL')}/api/execute/admin/${target}`, { method: 'POST',
    headers: { authorization: `Bearer ${required('ADMIN_CONSOLE_TOKEN')}`, 'content-type': 'application/json' }, body: JSON.stringify(input),
    signal: AbortSignal.timeout(90_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`admin ${target}: ${body.error?.message ?? response.status}`);
  return body;
}

if (command === 'admin') {
  const image = imageArgument ?? images.admin;
  if (!imageRef.test(image ?? '')) throw new Error('Pass the Admin image by digest (or run release-images.mjs)');
  const gatewayKey = Buffer.from(required('GATEWAY_JWT_SECRET'));
  const config = { EMBODY_APP: 'admin', DATABASE_URL: required('ADMIN_DATABASE_URL'), DATABASE_SCHEMA: 'embody_admin',
    PLATFORM_DATABASE_URL: required('PLATFORM_DATABASE_URL'), DEMO_WORKSPACE_ID: workspaceId,
    GATEWAY_JWT_ISSUER: 'embody-demo', GATEWAY_JWT_SECRET: appKey(gatewayKey, 'admin'), GATEWAY_SIGNING_KEY: required('GATEWAY_JWT_SECRET'),
    // Published services (and Kanban/CRM) are invoked by the gateway, and by Admin for health and manifests.
    GATEWAY_INVOKERS: `${gatewayIdentity},serviceAccount:${deployer}`,
    ...(env.ANTHROPIC_API_KEY ? { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY } : {}) };
  const version = await putSecret(adminSecret, JSON.stringify(config));
  gcloud(['secrets', 'add-iam-policy-binding', adminSecret, `--member=serviceAccount:${deployer}`, '--role=roles/secretmanager.secretAccessor']);
  const previous = gcloud(['run', 'services', 'describe', adminService, `--region=${region}`, '--format=value(status.latestReadyRevisionName)'], true).stdout.trim();
  if (previous) console.log(`Admin's serving revision (rollback target): ${previous}`);
  const url = gcloud(['run', 'deploy', adminService, `--region=${region}`, `--image=${image}`, `--service-account=${deployer}`,
    '--no-allow-unauthenticated', '--min=0', '--max=1', '--cpu=1', '--memory=512Mi', '--concurrency=10', '--cpu-throttling',
    '--cpu-boost', '--timeout=60', '--port=8080', '--labels=managed-by=embody,embody-app=app_admin0001',
    '--set-env-vars=EMBODY_CONFIG_FILE=/var/run/secrets/admin/config.json',
    `--set-secrets=/var/run/secrets/admin/config.json=${adminSecret}:${version}`, '--format=value(status.url)']).stdout.trim();
  gcloud(['run', 'services', 'add-iam-policy-binding', adminService, `--region=${region}`, `--member=${gatewayIdentity}`, '--role=roles/run.invoker']);
  const revision = gcloud(['run', 'services', 'describe', adminService, `--region=${region}`, '--format=value(status.latestReadyRevisionName)']).stdout.trim();
  // Register what the service serves: its manifest, read with the deployer's ID token and Admin's key
  // when this account may impersonate the deployer; otherwise compiled from this checkout's build,
  // which is the source the image was built from (the gateway's tool and GenUI checks then match).
  const idToken = gcloud(['auth', 'print-identity-token', `--impersonate-service-account=${deployer}`, `--audiences=${url}`, '--include-email'], true);
  let served;
  if (idToken.status === 0) {
    const bearer = await issueGatewayToken({ orgId: workspaceId, actorId: 'deploy-apps', actorType: 'system', roles: [], scopes: [] },
      'admin#manifest', `m-${Date.now()}`, { issuer: 'embody-demo', key: appKeyBytes(gatewayKey, 'admin'), ttlSeconds: 60 });
    for (let attempt = 0; attempt < 10 && !served; attempt++) {
      const response = await fetch(`${url}/embody/manifest`, { headers: { authorization: `Bearer ${idToken.stdout.trim()}`, 'x-gateway-auth': `Bearer ${bearer}` } });
      if (response.ok) served = await response.json(); else await new Promise(resolve => setTimeout(resolve, 3000));
    }
  } else {
    const { createAdminApp } = await import('@embody-apps/admin');
    const { Kernel } = await import('@embody/core');
    const { compileHostPresentation } = await import('@embody/host');
    const { SqliteStorage } = await import('@embody/storage');
    const definition = createAdminApp();
    const storage = new SqliteStorage({ filename: ':memory:' });
    await storage.ensureSchema();
    const kernel = new Kernel({ plugins: definition.plugins, storage });
    try { await kernel.boot(); served = { version: definition.version, manifest: compileHostPresentation(definition, kernel.manifest).manifest }; }
    finally { await kernel.stop(); }
    console.log('Registered the manifest compiled from this checkout (no permission to impersonate the deployer).');
  }
  if (!served?.manifest) throw new Error('Admin did not serve its manifest');
  const registration = { protocolVersion: 1, appId: 'admin', version: served.version, endpoint: url, healthCheckUrl: `${url}/health`, manifest: served.manifest };
  const store = await openPlatformStore(required('PLATFORM_DATABASE_URL'), caFile, { allowPrivateEndpoints: false });
  const { releases, probe } = openPlatformExtras(required('PLATFORM_DATABASE_URL'), caFile);
  try {
    const at = new Date().toISOString();
    const releaseId = `rel_${sha256(`${DEMO_APPS.admin}:${image}`).slice(7, 19)}`;
    if (!(await releases.get(workspaceId, DEMO_APPS.admin, releaseId)))
      await appendRelease(releases, workspaceId, DEMO_APPS.admin, { releaseId, state: 'deploying', name: 'admin', title: 'Admin', source: 'hosted',
        artifact: { kind: 'image', digest: image.split('@')[1], runtime: image }, manifestHash: sha256(stableStringify(served.manifest)),
        runner: { provider: 'cloud-run-revision', service: `${adminService}/${revision}` }, migrations: { remap: [], clear: [], deleted: [] },
        changes: ['Admin as its own Cloud Run service'], baseReleaseId: null, createdBy: 'deploy-apps', createdAt: at, ref: {}, registration: null }, at);
    const current = (await store.snapshot(workspaceId))?.apps.find(a => a.appId === DEMO_APPS.admin) ?? null;
    if (current?.state === 'deleted') throw new Error('Admin was deleted from this workspace');
    await store.putApp({ workspaceId, appId: DEMO_APPS.admin, registration, activeRelease: releaseId,
      state: current?.state === 'disabled' ? 'disabled' : 'ready' }, current?.revision ?? null);
    await markLive(releases, workspaceId, DEMO_APPS.admin, releaseId, at, registration);
  } finally { await store.close(); await releases.close(); await probe.end(); }
  console.log(`Admin: ${url} (revision ${revision}), catalogued as ${DEMO_APPS.admin}; only the gateway may invoke it.`);
  if (previous) console.log(`Roll back Admin with: gcloud run services update-traffic ${adminService} --region=${region} --to-revisions=${previous}=100 --project=${project}`);
} else if (command === 'stage') {
  if (name !== 'kanban' && name !== 'crm') throw new Error('stage kanban|crm');
  const image = imageArgument ?? images[name];
  if (!imageRef.test(image ?? '')) throw new Error(`Pass the ${name} image by digest (or run release-images.mjs)`);
  const appId = DEMO_APPS[name];
  // The app's runtime role URL, in a secret of its own that app services (and only they) read.
  await putSecret(`embody-${appId}-database-url`, required(name === 'kanban' ? 'KANBAN_DATABASE_URL' : 'CRM_DATABASE_URL'), `managed-by=embody,embody-app=${appId}`);
  gcloud(['secrets', 'add-iam-policy-binding', `embody-${appId}-database-url`, `--member=serviceAccount:${runtimeAccount}`, '--role=roles/secretmanager.secretAccessor']);
  const target = `gcp-${project}-${region}`;
  const { targets } = await admin('publish.targets');
  if (!targets.find(t => t.id === target)?.ready) {
    const specImage = env.SPEC_RUNTIME_IMAGE ?? gcloud(['artifacts', 'docker', 'images', 'list', `${region}-docker.pkg.dev/${project}/embody/spec-runtime`,
      '--sort-by=~UPDATE_TIME', '--limit=1', '--format=value(format("{0}@{1}",package,version))']).stdout.trim();
    await admin('publish.saveTarget', { kind: 'gcp', config: { project, region, image: specImage, runtimeServiceAccount: runtimeAccount,
      databaseAdminSecret: 'embody-db-admin', databaseCaSecret: 'embody-db-ca' } });
    const check = await admin('publish.check', { target });
    if (!check.ok) throw new Error(`Target check failed: ${JSON.stringify(check.steps)}`);
  }
  let status = await admin('publish.deployImage', { appId, name, target, image, activate: false,
    env: { DATABASE_SCHEMA: `embody_${name}` }, secrets: { DATABASE_URL: `${appId}-database-url` },
    changes: [`${name === 'kanban' ? 'Kanban' : 'CRM'} as its own Cloud Run service (image ${image.split('@')[1].slice(0, 19)})`] });
  // Admin advances its outbox during requests: ask until the release is staged (or live, or failed).
  for (let i = 0; i < 90 && !['staged', 'live', 'failed'].includes(status.status); i++) {
    await new Promise(resolve => setTimeout(resolve, 5000));
    status = await admin('publish.imageStatus', { deploymentId: status.id });
  }
  const release = status.releases.at(-1);
  console.log(`${name}: ${status.status} v${release.version} ${release.endpoint ?? ''}${status.error ? ` (${status.error})` : ''}`);
  if (status.status !== 'staged' && status.status !== 'live') process.exitCode = 1;
} else if (command === 'activate') {
  if (name !== 'kanban' && name !== 'crm') throw new Error('activate kanban|crm');
  const current = await admin('publish.imageStatus', { appId: DEMO_APPS[name] });
  if (!current) throw new Error(`${name} has no image release`);
  const status = await admin('publish.activateImage', { deploymentId: current.id });
  console.log(`${name}: ${status.status}, live v${status.liveVersion} at ${status.releases.find(r => r.state === 'live')?.endpoint}`);
} else if (command === 'status') {
  for (const app of ['kanban', 'crm']) {
    const status = await admin('publish.imageStatus', { appId: DEMO_APPS[app] }).catch(error => ({ error: error.message }));
    console.log(app, JSON.stringify(status && { status: status.status, error: status.error ?? null,
      releases: status.releases?.map(r => `v${r.version} ${r.state} ${r.endpoint ?? ''}`) }));
  }
} else {
  console.error('Usage: deploy-apps.mjs admin [image] | stage kanban|crm [image] | activate kanban|crm | status');
  process.exitCode = 2;
}
