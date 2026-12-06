import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join, basename } from 'node:path';
const destination = process.argv[2];
if (!destination || !destination.startsWith('/')) throw new Error('Supply an absolute empty build-context directory');
const root = resolve(import.meta.dirname, '../../..');
const source = JSON.parse(await readFile(join(root,'.embody/framework/source.json'),'utf8'));
// d0f2454: control-plane data for apps; GenUI record items (embody feat/admin-console-poc).
if (source.commit !== 'd0f24540697434624a44b859b334f791701a8017') throw new Error('Framework candidate changed; review before building');
const clean = path => {
  const name = basename(path);
  return !['node_modules','dist','.embody','.git','coverage'].includes(name)
    && !(name.startsWith('.env') && !name.endsWith('.example'))
    && !/\.(sqlite|db)(-|$)|\.log$/.test(name);
};
await mkdir(join(destination,'repo'),{recursive:true});
for (const file of ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.base.json'])
  await cp(join(root,file),join(destination,'repo',file));
// The gateway's workspace dependencies: bundled apps, Admin (control plane), the spec runtime, the platform package.
for (const dir of ['apps/gateway','apps/kanban','apps/crm','apps/admin','apps/spec-runtime','packages/codex-theme','packages/kanban-design','packages/platform']) {
  await mkdir(join(destination,'repo',dir),{recursive:true});
  await cp(join(root,dir),join(destination,'repo',dir),{recursive:true,filter:clean});
}
await cp(join(root,'.embody/framework'),join(destination,'framework'),{recursive:true});
await cp(join(root,'apps/gateway/Dockerfile'),join(destination,'Dockerfile'));
await writeFile(join(destination,'.gcloudignore'),'\n');
console.log(`Prepared sanitized context at ${destination}; framework ${source.commit}`);
