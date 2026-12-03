import { parseEnv } from 'node:util';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const project = 'embody-cloud';
const region = 'europe-north1';
const registryRegion = 'us-central1';
const service = 'embody-demo';
const identity = `${service}-run@${project}.iam.gserviceaccount.com`;
const secret = `${service}-runtime`;
const image = process.argv[2];
if (!image || !image.startsWith(`${registryRegion}-docker.pkg.dev/${project}/`) || !image.includes('@sha256:')) throw new Error('Supply the reviewed immutable image digest');
const env = parseEnv(await readFile(new URL('../.env',import.meta.url),'utf8'));
const variables = Object.fromEntries(['DEMO_ORG_ID','KANBAN_DATABASE_URL','CRM_DATABASE_URL','GATEWAY_JWT_SECRET','GATEWAY_CREDENTIALS_JSON'].map(key => {
  if (!env[key]) throw new Error(`Missing ${key}; run configure first`);
  return [key,env[key]];
}));
JSON.parse(variables.GATEWAY_CREDENTIALS_JSON);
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
    '--allow-unauthenticated','--min=0','--max=1','--cpu=0.08','--memory=256Mi','--concurrency=1',
    '--execution-environment=gen1','--cpu-throttling','--no-cpu-boost','--timeout=60','--session-affinity','--port=8080',
    '--set-env-vars=DEMO_CONFIG_FILE=/var/run/secrets/demo/runtime.json',
    `--set-secrets=/var/run/secrets/demo/runtime.json=${secret}:${version}`,
    '--format=value(status.url)']);
  const url=result.stdout.trim();
  const localEnv=new URL('../.env',import.meta.url);
  const current=(await readFile(localEnv,'utf8')).split('\n').filter(line=>!line.startsWith('EMBODY_GATEWAY_URL='));
  await writeFile(localEnv,current.join('\n').trimEnd()+`\nEMBODY_GATEWAY_URL='${url}'\n`,{mode:0o600});
  console.log(`Deployed gateway: ${url}`);
  console.log('Owner/agent tokens remain in ignored apps/gateway/.env; database admin credentials were not uploaded.');
} finally { await rm(dir,{recursive:true,force:true}); }
