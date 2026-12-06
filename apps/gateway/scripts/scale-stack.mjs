// Scale check for the Admin page: a gateway with the platform store in a disposable loopback
// Postgres already seeded by `pnpm test:scale` (thousands of apps), Admin, and the built Admin web
// page on http://127.0.0.1:5193 (the page's calls are proxied with an owner token it never sees).
//   SCALE_DATABASE_URL=postgresql://…@127.0.0.1:…/scale node scripts/scale-stack.mjs <built web dir>
import { createServer, request as httpRequest } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Pool } from 'pg';
import { newCredential } from '@embody/gateway';
import { SqliteStorage } from '@embody/storage';
import { ADMIN_SCOPES, createAdminApp } from '@embody-apps/admin';
import { PostgresReleaseStore } from '@embody-apps/platform';
import { startDemo } from '../dist/src/runtime.js';
import { DEMO_APPS, openPlatformStore, platformConfig, PLATFORM_SCHEMA } from '../dist/src/platform.js';
import { CachedGatewayStore, postgresCatalogSource } from '../dist/src/scale.js';

const web = process.argv[2];
const adminUrl = process.env.SCALE_DATABASE_URL;
if (!web || !adminUrl || !['127.0.0.1', 'localhost'].includes(new URL(adminUrl).hostname)) throw new Error('Usage: SCALE_DATABASE_URL=<loopback> scale-stack.mjs <web dir>');
const ws = 'ws_scale0001';
const url = new URL(adminUrl); url.username = `${PLATFORM_SCHEMA}_runtime`; url.password = 'scale-disposable';
const config = platformConfig(url.toString());
const probe = new Pool({ ...config, max: 2 });
const store = new CachedGatewayStore(await openPlatformStore(url.toString()), postgresCatalogSource(probe));
const releases = new PostgresReleaseStore(config);
const snapshot = await store.snapshot(ws);
if (!snapshot) throw new Error('Run the scale test first to seed the database');
const storage = new SqliteStorage({ filename: join(await mkdtemp(join(tmpdir(), 'scale-admin-')), 'admin.sqlite') });
await storage.ensureSchema();
const runtime = await startDemo({ workspaceId: ws, store, releases, signingKey: Buffer.from('z'.repeat(64)), port: 4430, host: '127.0.0.1',
  remoteApps: 'any', apps: [{ definition: createAdminApp({ platform: { store, releases } }), storage }] });
// A person who can read every app (one grant per app, the common shape for a workspace admin).
const { token, credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  grants: [...snapshot.apps.map(a => ({ workspaceId: ws, appId: a.appId, role: 'app-caller' })),
    { workspaceId: ws, appId: DEMO_APPS.admin, role: 'operator' }],
  principal: { orgId: ws, actorId: 'scale-viewer', actorType: 'human', roles: [], scopes: [...ADMIN_SCOPES] } });
await store.putCredential(credential, null);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
createServer(async (req, res) => {
  if (req.url.startsWith('/api/') || req.url.startsWith('/mcp')) {
    const upstream = httpRequest(`${runtime.workspaceUrl}${req.url}`, { method: req.method,
      headers: { 'content-type': req.headers['content-type'] ?? 'application/json', authorization: `Bearer ${token}` } },
      reply => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res); });
    return void req.pipe(upstream);
  }
  const path = normalize(req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0]).replace(/^(\.\.[/\\])+/, '');
  const body = await readFile(join(web, path)).catch(() => null);
  if (!body) return void res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[extname(path)] ?? 'application/octet-stream' }).end(body);
}).listen(Number(process.env.SCALE_PAGE_PORT ?? 5193), '127.0.0.1');
console.log(`Scale Admin page: http://127.0.0.1:${process.env.SCALE_PAGE_PORT ?? 5193} (${snapshot.apps.length} apps)`);
