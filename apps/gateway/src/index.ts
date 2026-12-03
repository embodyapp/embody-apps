import { readConfig } from './config.js';
import { startDemo } from './runtime.js';
import { openRuntimeStorage } from './storage.js';
import type { AppDefinition } from '@embody/host';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const secretConfig = process.env.DEMO_CONFIG_FILE
  ? JSON.parse(readFileSync(process.env.DEMO_CONFIG_FILE, 'utf8')) as NodeJS.ProcessEnv
  : {};
const config = readConfig({ ...process.env, ...secretConfig });
const caFile = config.caFile ?? fileURLToPath(new URL('../../supabase-ca.crt', import.meta.url));
const apps = [];
for (const [name, connectionString] of [['kanban', config.kanbanUrl], ['crm', config.crmUrl]] as const) {
  const { default: definition } = await import(new URL(`../../../${name}/dist/embody.config.js`, import.meta.url).href) as { default: AppDefinition };
  apps.push({ definition, storage: await openRuntimeStorage(connectionString, `embody_${name}`, caFile) });
}
const runtime = await startDemo({ ...config, apps });
console.log(`Demo gateway listening on ${runtime.url}`);
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  void runtime.stop().catch(() => { console.error('Demo shutdown failed'); process.exitCode = 1; });
});
