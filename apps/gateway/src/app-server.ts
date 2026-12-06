// Entry point of the Kanban, CRM and Admin images: one code app per process (a Cloud Run service
// per app), behind the hosted workspace gateway. The image's Dockerfile target sets EMBODY_APP.
// Configuration comes from the environment, optionally merged with a JSON file (EMBODY_CONFIG_FILE,
// a mounted Secret Manager secret):
//   EMBODY_APP                 kanban | crm | admin
//   GATEWAY_JWT_ISSUER         the gateway's issuer (embody-demo)
//   GATEWAY_JWT_SECRET         this app's own derived key, appKey(gatewayKey, app) — never the gateway's key
//   DATABASE_URL               the app's LOGIN runtime role (DML only); DATABASE_SCHEMA embody_<app>
//   DATABASE_CA                PEM of the database CA (defaults to the bundled Supabase CA)
// Admin only (the control plane):
//   PLATFORM_DATABASE_URL      the embody_platform runtime role (catalog, credentials, release log)
//   GATEWAY_SIGNING_KEY        the gateway's key: Publish derives each published app's key from it
//   GATEWAY_INVOKERS           IAM members that may invoke published services (the gateway's identity)
//   DEMO_WORKSPACE_ID          the workspace Admin's Publish targets sign records tokens for
//   ANTHROPIC_API_KEY          Builder and Chat (optional; they refuse without it)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AppDefinition } from '@embody/host';
import { appKeyBytes } from '@embody-apps/platform';
import { startAppServer } from './standalone.js';
import { openRuntimeStorage } from './storage.js';
import { openPlatformExtras, openPlatformStore } from './platform.js';
import { googleIdentityTokens } from './identity.js';
import { workspaceIdSchema } from './config.js';

const file = process.env.EMBODY_CONFIG_FILE;
const env: NodeJS.ProcessEnv = { ...process.env, ...(file ? JSON.parse(readFileSync(file, 'utf8')) as NodeJS.ProcessEnv : {}) };
const name = env.EMBODY_APP;
if (name !== 'kanban' && name !== 'crm' && name !== 'admin') throw new Error('EMBODY_APP must be kanban, crm or admin');
const required = (key: string) => {
  const value = env[key];
  if (!value) throw new Error(`${key} is required`);
  return value;
};
const issuer = env.GATEWAY_JWT_ISSUER ?? 'embody-demo';
const key = Buffer.from(required('GATEWAY_JWT_SECRET'));
if (key.byteLength < 32) throw new Error('GATEWAY_JWT_SECRET must contain at least 32 bytes');
const caFile = fileURLToPath(new URL('../../supabase-ca.crt', import.meta.url));
const schema = env.DATABASE_SCHEMA ?? `embody_${name}`;
if (schema !== `embody_${name}`) throw new Error(`DATABASE_SCHEMA must be embody_${name}`);
const storage = await openRuntimeStorage(required('DATABASE_URL'), schema, caFile, env.DATABASE_CA || undefined);

const closers: (() => Promise<unknown>)[] = [];
let definition: AppDefinition;
if (name === 'admin') {
  const gatewayKey = Buffer.from(required('GATEWAY_SIGNING_KEY'));
  // Admin holds only its own key for its calls; the gateway key is for Publish (deriving app keys).
  if (key.equals(gatewayKey)) throw new Error('GATEWAY_JWT_SECRET must be Admin\'s own key, not the gateway key');
  if (!appKeyBytes(gatewayKey, 'admin').equals(key)) throw new Error('GATEWAY_JWT_SECRET is not Admin\'s key for this gateway');
  const workspaceId = workspaceIdSchema.parse(required('DEMO_WORKSPACE_ID'));
  const platformUrl = required('PLATFORM_DATABASE_URL');
  const store = await openPlatformStore(platformUrl, caFile, { allowPrivateEndpoints: false });
  const { releases, probe } = openPlatformExtras(platformUrl, caFile);
  closers.push(() => store.close(), () => releases.close(), () => probe.end());
  const { createAdminApp } = await import('@embody-apps/admin');
  const identityToken = googleIdentityTokens({ metadata: !!env.K_SERVICE });
  definition = createAdminApp({ platform: { store, releases },
    gcp: { gateway: { issuer, key: gatewayKey, workspaceId }, identityToken,
      invokers: (env.GATEWAY_INVOKERS ?? '').split(',').map(m => m.trim()).filter(Boolean) } }) as unknown as AppDefinition;
} else {
  const dist = new URL(`../../../${name}/dist/`, import.meta.url);
  definition = (await import(new URL('embody.config.js', dist).href) as { default: AppDefinition }).default;
}
const server = await startAppServer({ definition, storage, issuer, key, host: '0.0.0.0', port: Number(env.PORT ?? 8080) });
console.log(`${server.name} ${server.version} listening on ${server.url}`);
let closing = false;
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  if (closing) return;
  closing = true;
  // Stopping the kernel closes the app's storage.
  void server.stop().then(() => Promise.all(closers.map(c => c())))
    .catch(error => { console.error(`${name} shutdown failed: ${(error as Error).message}`); process.exitCode = 1; });
});
