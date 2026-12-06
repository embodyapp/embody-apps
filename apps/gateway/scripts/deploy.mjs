// Deploys the workspace gateway (gateway only: Kanban, CRM and Admin are their own services).
//   node apps/gateway/scripts/deploy.mjs <image@sha256:…> [--no-traffic --tag=<name>]
// --no-traffic: the new revision gets no traffic, only its tagged URL (https://<tag>---<service>…),
// for a smoke test before `gcloud run services update-traffic`. Prints the serving revision (the
// rollback target) before changing anything. Reads GATEWAY_ENV_FILE (default ../.env).
import { parseEnv } from 'node:util';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const project = 'embody-cloud';
const region = 'europe-north1';
const service = 'embody-demo';
const identity = `${service}-run@${project}.iam.gserviceaccount.com`;
const secret = `${service}-runtime`;
const image = process.argv[2];
const noTraffic = process.argv.includes('--no-traffic');
const tag = process.argv.find(a => a.startsWith('--tag='))?.slice('--tag='.length);
if (noTraffic && !/^[a-z][a-z0-9-]{0,30}$/.test(tag ?? '')) throw new Error('--no-traffic needs --tag=<name> (lower case)');
// Gateway images: the old us-central1 test repository, or the europe-north1 `embody` repository.
if (!image || !/^(us-central1|europe-north1)-docker\.pkg\.dev\/embody-cloud\/[a-z0-9._-]+\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(image))
  throw new Error('Supply the reviewed immutable gateway image digest');
const envFile = process.env.GATEWAY_ENV_FILE ?? new URL('../.env', import.meta.url);
const env = parseEnv(await readFile(envFile,'utf8'));
// Gateway only: the platform connection, the workspace id and the signing key. App database URLs
// now belong to each app's own service (see deploy-apps.mjs).
const variables = Object.fromEntries(['DEMO_WORKSPACE_ID','PLATFORM_DATABASE_URL','GATEWAY_JWT_SECRET'].map(key => {
  if (!env[key]) throw new Error(`Missing ${key}; run configure.mjs and configure-hosted.mjs first`);
  return [key,env[key]];
}));
function gcloud(args, optional=false) {
  const result = spawnSync('gcloud',[...args,`--project=${project}`,'--quiet'],{encoding:'utf8'});
  if (result.status !== 0 && !optional) throw new Error(`gcloud ${args.slice(0,3).join(' ')} failed: ${result.stderr}`);
  return result;
}
function missing(result) {
  if (result.status === 0) return false;
  if (!/NOT_FOUND|not found|does not exist/i.test(result.stderr)) throw new Error('GCP resource inspection failed; refusing to assume resource is missing');
  return true;
}
// Record the serving revision first so a rollback target is known before anything changes.
const serving = gcloud(['run','services','describe',service,`--region=${region}`,'--format=json(status.traffic)'],true);
const previous = serving.status === 0 ? (JSON.parse(serving.stdout).status?.traffic ?? []).filter(t => t.percent === 100).map(t => t.revisionName)[0] : undefined;
if (previous) console.log(`Serving revision (rollback target): ${previous}`);
if (missing(gcloud(['iam','service-accounts','describe',identity],true))) gcloud(['iam','service-accounts','create',`${service}-run`,'--display-name=Embody demo runtime']);
if (missing(gcloud(['secrets','describe',secret],true))) gcloud(['secrets','create',secret,'--replication-policy=automatic']);
const dir = await mkdtemp(join(tmpdir(),'embody-demo-secrets-'));
try {
  const file = join(dir,'runtime.json');
  await writeFile(file,JSON.stringify(variables),{mode:0o600});
  const versionName = gcloud(['secrets','versions','add',secret,`--data-file=${file}`,'--format=value(name)']).stdout.trim();
  const version = versionName.split('/').at(-1);
  if (!/^\d+$/.test(version ?? '')) throw new Error('Could not identify secret version');
  gcloud(['secrets','add-iam-policy-binding',secret,`--member=serviceAccount:${identity}`,'--role=roles/secretmanager.secretAccessor']);
  const result = gcloud(['run','deploy',service,`--region=${region}`,`--image=${image}`,`--service-account=${identity}`,
    // One instance that takes concurrent requests: MCP sessions live in the instance's memory, and
    // with concurrency 1 (forced below 1 vCPU) a client's parallel requests start a second instance
    // that doesn't know the session. Billing stays per request (CPU throttled between requests).
    '--allow-unauthenticated','--min=0','--max=1','--cpu=1','--memory=512Mi','--concurrency=20',
    '--execution-environment=gen1','--cpu-throttling','--cpu-boost','--timeout=60','--session-affinity','--port=8080',
    ...(noTraffic ? ['--no-traffic', `--tag=${tag}`] : []),
    `--set-env-vars=DEMO_CONFIG_FILE=/var/run/secrets/demo/runtime.json,EMBODY_IMAGE_DIGEST=${image.split('@')[1]}`,
    // Replace every earlier secret mount (the bundled profile's included app database URLs).
    `--set-secrets=/var/run/secrets/demo/runtime.json=${secret}:${version}`,
    '--format=value(status.url)']);
  const base = result.stdout.trim();
  const revision = gcloud(['run','services','describe',service,`--region=${region}`,'--format=value(status.latestCreatedRevisionName)']).stdout.trim();
  if (noTraffic) {
    const tagged = `https://${tag}---${new URL(base).host}`;
    console.log(`Deployed revision ${revision} with no traffic: ${tagged}/w/${variables.DEMO_WORKSPACE_ID}`);
    console.log(`Shift traffic with: gcloud run services update-traffic ${service} --region=${region} --to-revisions=${revision}=100 --project=${project}`);
  } else {
    const url=`${base}/w/${variables.DEMO_WORKSPACE_ID}`;
    const current=(await readFile(envFile,'utf8')).split('\n').filter(line=>!line.startsWith('EMBODY_GATEWAY_URL='));
    await writeFile(envFile,current.join('\n').trimEnd()+`\nEMBODY_GATEWAY_URL='${url}'\n`,{mode:0o600});
    console.log(`Deployed gateway revision ${revision}: ${url} (MCP: ${url}/mcp)`);
  }
  if (previous) console.log(`Roll back with: gcloud run services update-traffic ${service} --region=${region} --to-revisions=${previous}=100 --project=${project}`);
  console.log('Owner/agent tokens remain in the ignored env file; database admin credentials were not uploaded.');
} finally { await rm(dir,{recursive:true,force:true}); }
