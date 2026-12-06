// Makes a clean Docker build context for the spec runtime image: the workspace files it needs,
// without node_modules, build output, local databases or .env files.
import { cp, mkdir, readdir, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
const destination = process.argv[2];
if (!destination || !destination.startsWith('/')) throw new Error('Supply an absolute, empty build-context directory');
if ((await readdir(destination).catch(() => [])).length) throw new Error('The build-context directory must be empty');
const root = resolve(import.meta.dirname, '../../..');
const clean = path => {
  const name = basename(path);
  return !['node_modules', 'dist', '.embody', '.git', 'coverage'].includes(name)
    && !(name.startsWith('.env') && !name.endsWith('.example'))
    && !/\.(sqlite|db)(-|$)|\.log$/.test(name);
};
await mkdir(join(destination, 'repo'), { recursive: true });
for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.base.json'])
  await cp(join(root, file), join(destination, 'repo', file));
for (const dir of ['apps/spec-runtime', 'packages/codex-theme'])
  await cp(join(root, dir), join(destination, 'repo', dir), { recursive: true, filter: clean });
await cp(join(root, '.embody/framework'), join(destination, 'framework'), { recursive: true });
await cp(join(root, 'apps/spec-runtime/Dockerfile'), join(destination, 'Dockerfile'));
await writeFile(join(destination, '.dockerignore'), '\n');
console.log(`Prepared the spec runtime build context at ${destination}`);
