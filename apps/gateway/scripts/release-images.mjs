// Builds the four hosted images from one sanitized context (prepare-release.mjs) for Cloud Run
// (linux/amd64), pushes them and prints each by digest:
//   node apps/gateway/scripts/release-images.mjs europe-north1-docker.pkg.dev/embody-cloud/embody [gateway kanban crm admin]
// Needs Docker with buildx and `gcloud auth configure-docker <location>-docker.pkg.dev` once.
// Writes the digests to apps/gateway/.embody/images.json (ignored), which deploy-apps.mjs reads.
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [registry, ...requested] = process.argv.slice(2);
if (!registry || !/^[a-z0-9-]+-docker\.pkg\.dev\/[a-z0-9-]+\/[a-z0-9._-]+$/.test(registry))
  throw new Error('Pass the Artifact Registry repository, e.g. europe-north1-docker.pkg.dev/embody-cloud/embody');
const targets = requested.length ? requested : ['gateway', 'kanban', 'crm', 'admin'];
for (const target of targets) if (!['gateway', 'kanban', 'crm', 'admin'].includes(target)) throw new Error(`Unknown target ${target}`);
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.slice(0, 2).join(' ')} failed`);
  return (result.stdout ?? '').trim();
};
const commit = run('git', ['rev-parse', '--short', 'HEAD']);
// A build from uncommitted work gets its own tag, so it never replaces the commit's image.
const dirty = run('git', ['status', '--porcelain']) ? `-wip${new Date().toISOString().replace(/\D/g, '').slice(0, 12)}` : '';
const context = await mkdtemp(join(tmpdir(), 'embody-release-'));
const output = new URL('../.embody/images.json', import.meta.url);
const images = JSON.parse(await readFile(output, 'utf8').catch(() => '{}'));
try {
  run('node', [new URL('./prepare-release.mjs', import.meta.url).pathname, context], { stdio: 'inherit' });
  for (const target of targets) {
    const repository = target === 'gateway' ? 'embody-gateway' : target;
    const tag = `${registry}/${repository}:${commit}${dirty}`;
    // The shared build stage is cached after the first target.
    run('docker', ['buildx', 'build', '--platform', 'linux/amd64', '--provenance=false', '--target', target, '--push', '-t', tag, context], { stdio: 'inherit' });
    const digest = run('docker', ['buildx', 'imagetools', 'inspect', tag, '--format', '{{json .Manifest.Digest}}']).replaceAll('"', '');
    if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Could not read the pushed digest');
    images[target] = `${registry}/${repository}@${digest}`;
    console.log(`${target}: ${images[target]}`);
  }
  await mkdir(new URL('../.embody/', import.meta.url), { recursive: true });
  await writeFile(output, JSON.stringify(images, null, 2) + '\n');
} finally { await rm(context, { recursive: true, force: true }); }
