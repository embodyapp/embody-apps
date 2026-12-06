// Builds the spec runtime image for Cloud Run (linux/amd64), pushes it to Artifact Registry and
// prints its reference by digest, which goes into Admin → Settings → Publish targets.
//   node apps/spec-runtime/scripts/release-image.mjs us-central1-docker.pkg.dev/<project>/embody
// Needs Docker with buildx and `gcloud auth configure-docker <location>-docker.pkg.dev` once.
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const registry = process.argv[2];
if (!registry || !/^[a-z0-9-]+-docker\.pkg\.dev\/[a-z0-9-]+\/[a-z0-9._-]+$/.test(registry))
  throw new Error('Pass the Artifact Registry repository, e.g. us-central1-docker.pkg.dev/my-project/embody');
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', ...options });
  if (result.status !== 0) throw new Error(`${command} ${args[0]} failed`);
  return (result.stdout ?? "").trim();
};
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const commit = run('git', ['rev-parse', '--short', 'HEAD']);
// A build from uncommitted work gets its own tag, so it never replaces the commit's image.
const dirty = run('git', ['status', '--porcelain']) ? `-wip${new Date().toISOString().replace(/\D/g, '').slice(0, 12)}` : '';
const tag = `${registry}/spec-runtime:${version}-${commit}${dirty}`;
const context = await mkdtemp(join(tmpdir(), 'spec-runtime-image-'));
try {
  run('node', [new URL('./prepare-image.mjs', import.meta.url).pathname, context], { stdio: 'inherit' });
  run('docker', ['buildx', 'build', '--platform', 'linux/amd64', '--provenance=false', '--push', '-t', tag, context], { stdio: 'inherit' });
  const digest = run('docker', ['buildx', 'imagetools', 'inspect', tag, '--format', '{{json .Manifest.Digest}}']).replaceAll('"', '');
  if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Could not read the pushed digest');
  console.log(`\nSpec runtime image (use this in Settings):\n${registry}/spec-runtime@${digest}`);
} finally { await rm(context, { recursive: true, force: true }); }
