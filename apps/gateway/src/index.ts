import { readConfig } from './config.js';
import { startDemo } from './runtime.js';
import { openPlatformExtras, openPlatformStore } from './platform.js';
import { CachedGatewayStore, postgresCatalogSource } from './scale.js';
import { googleIdentityTokens } from './identity.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Hosted profile: the workspace gateway on its own. Kanban, CRM and Admin are Cloud Run services
// of their own (see app-server.ts), reached like every published app: only when their HTTPS
// endpoint is in this workspace's catalog, with this service's Google ID token (Cloud Run IAM) and
// a per-app gateway token. Nothing is bundled, so no loopback endpoint is reachable or accepted.
const secretConfig = process.env.DEMO_CONFIG_FILE
  ? JSON.parse(readFileSync(process.env.DEMO_CONFIG_FILE, 'utf8')) as NodeJS.ProcessEnv
  : {};
const config = readConfig({ ...process.env, ...secretConfig });
const caFile = config.caFile ?? fileURLToPath(new URL('../../supabase-ca.crt', import.meta.url));
const { releases, probe } = openPlatformExtras(config.platformUrl, caFile);
// The catalog cache, shared by everything that reads the catalog (see scale.ts).
const store = new CachedGatewayStore(await openPlatformStore(config.platformUrl, caFile, { allowPrivateEndpoints: false }),
  postgresCatalogSource(probe));
// EMBODY_LOCAL_APPS=1 lets a local test of this layout reach catalogued http://127.0.0.1 apps
// (scripts/split-stack.mjs). Refused on Cloud Run, where only HTTPS services are reachable.
if (process.env.EMBODY_LOCAL_APPS === '1' && process.env.K_SERVICE) throw new Error('EMBODY_LOCAL_APPS is for local tests only');
const runtime = await startDemo({ ...config, store, apps: [], releases, source: 'hosted',
  remoteApps: process.env.EMBODY_LOCAL_APPS === '1' ? 'any' : 'https',
  ...(process.env.EMBODY_IMAGE_DIGEST ? { image: process.env.EMBODY_IMAGE_DIGEST } : {}),
  identityToken: googleIdentityTokens({ metadata: true }) });
console.log(`Workspace gateway listening on ${runtime.workspaceUrl}`);
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  void runtime.stop().then(() => Promise.all([store.close(), releases.close(), probe.end()]))
    .catch(() => { console.error('Gateway shutdown failed'); process.exitCode = 1; });
});
