import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { issueGatewayToken, MemoryGatewayStore, newCredential, type GatewayStore } from '@embody/gateway';
import { SqliteStorage } from '@embody/storage';
import type { AppDefinition } from '@embody/host';
import { appKey, appKeyBytes } from '@embody-apps/platform';
import { MANIFEST_PATH, manifestAudience, startAppServer } from './standalone.js';
import { startDemo } from './runtime.js';
import { readConfig } from './config.js';

// Kanban/CRM/Admin as their own services (one Cloud Run service per app), behind a gateway that
// runs no app itself.
const ws = 'ws_split00001';
const gatewayKey = Buffer.alloc(32, 7);
const cleanup: (() => Promise<unknown>)[] = [];
const crm = (await import(new URL('../../crm/dist/embody.config.js', import.meta.url).href) as { default: AppDefinition }).default;
afterEach(async () => { vi.restoreAllMocks(); for (const step of cleanup.splice(0).reverse()) await step(); });

async function crmService() {
  const dir = await mkdtemp(join(tmpdir(), 'standalone-crm-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const storage = new SqliteStorage({ filename: join(dir, 'crm.sqlite') });
  await storage.ensureSchema();
  cleanup.push(() => storage.close());
  const server = await startAppServer({ definition: crm, storage, issuer: 'embody-demo',
    key: appKeyBytes(gatewayKey, 'crm'), port: 0 });
  cleanup.push(() => server.stop());
  return { server, storage };
}
const token = (key: Uint8Array, audience: string, orgId = ws) => issueGatewayToken({ orgId, actorId: 'owner', actorType: 'human',
  roles: [], scopes: ['crm:*', 'relationships:*', 'sales:*', 'success:*'] }, audience, `t-${Math.random()}`, { issuer: 'embody-demo', key, ttlSeconds: 60 });

it('accepts only gateway tokens signed with its own key, and serves its manifest only to the deployer\'s token', async () => {
  const { server } = await crmService();
  const execute = (headers: Record<string, string>) => fetch(`${server.url}/execute`, { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ protocolVersion: 1, target: 'relationships.account.list', input: {} }) });
  expect((await execute({})).status).toBe(401);
  // Signed with the gateway's key (not this app's), or for another app: refused.
  expect((await execute({ 'x-gateway-auth': `Bearer ${await token(gatewayKey, 'crm')}` })).status).toBe(401);
  expect((await execute({ 'x-gateway-auth': `Bearer ${await token(appKeyBytes(gatewayKey, 'kanban'), 'kanban')}` })).status).toBe(401);
  // `authorization` is Cloud Run's IAM header, never the app token.
  expect((await execute({ authorization: `Bearer ${await token(appKeyBytes(gatewayKey, 'crm'), 'crm')}` })).status).toBe(401);
  expect((await execute({ 'x-gateway-auth': `Bearer ${await token(appKeyBytes(gatewayKey, 'crm'), 'crm')}` })).status).toBe(200);

  const manifest = (headers: Record<string, string>) => fetch(`${server.url}${MANIFEST_PATH}`, { headers });
  expect((await manifest({})).status).toBe(401);
  expect((await manifest({ 'x-gateway-auth': `Bearer ${await token(appKeyBytes(gatewayKey, 'crm'), 'crm')}` })).status).toBe(401);
  const served = await manifest({ 'x-gateway-auth': `Bearer ${await token(appKeyBytes(gatewayKey, 'crm'), manifestAudience('crm'))}` });
  expect(served.status).toBe(200);
  expect(await served.json()).toMatchObject({ appId: 'crm', version: server.version, manifest: JSON.parse(JSON.stringify(server.manifest)) });
  expect((await fetch(`${server.url}/health`)).status).toBe(200);
});

it('runs its outbox during requests: a won deal has its onboarding handoff when the call returns', async () => {
  const { server } = await crmService();
  const store: GatewayStore = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  await store.putApp({ workspaceId: ws, appId: 'app_crm00001', activeRelease: 'rel_crm0000001', state: 'ready',
    registration: server.registration() }, null);
  // The gateway runs no app: `apps` is empty, it only routes to the catalogued endpoint.
  const gateway = await startDemo({ workspaceId: ws, store, signingKey: gatewayKey, port: 0, host: '127.0.0.1', apps: [], remoteApps: 'any' });
  cleanup.push(() => gateway.stop());
  expect(gateway.hosts).toHaveLength(0);
  const { token: bearer, credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: [{ workspaceId: ws, appId: 'app_crm00001', role: 'app-caller' }],
    principal: { orgId: ws, actorId: 'owner', actorType: 'human', roles: [], scopes: ['crm:*', 'relationships:*', 'sales:*', 'success:*'] } });
  await store.putCredential(credential, null);
  const call = async (target: string, input: object) => {
    const response = await fetch(`${gateway.workspaceUrl}/api/execute/crm/${target}`, { method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(input) });
    const body = await response.json() as any;
    if (!response.ok) throw new Error(`${target}: ${JSON.stringify(body)}`);
    return body;
  };
  const account = await call('relationships.account.create', { data: { name: 'Example customer' } });
  const opportunity = await call('sales.opportunity.create', { data: { accountId: account.id, title: 'Host operations app',
    useCase: 'Run an agent-native support workflow', ownerId: 'founder', currency: 'USD', nextAction: 'Schedule discovery', nextActionAt: '2026-11-01T10:00:00Z' } });
  const contact = await call('relationships.contact.create', { data: { accountId: account.id, name: 'Buyer', email: 'buyer@example.com', role: 'buyer' } });
  await call('sales.opportunity.update', { id: opportunity.id, data: { decisionContactId: contact.id, evaluationGoal: 'Complete one real support workflow',
    evaluationEvidence: 'Customer confirmed successful agent action in evaluation', hostingScope: 'One production app with managed operations',
    region: 'Customer agreed region', proposedMonthlyMinor: 12500 } });
  await call('sales.moveStage', { id: opportunity.id, expectedStage: 'discovery', stage: 'won', acceptedTermsReference: 'agreement:example-001' });
  // No timer, no second request: the handoff was made before the won call's response ended.
  const engagements = await call('success.engagement.list', {});
  expect((engagements.rows ?? engagements.items ?? engagements).map((r: { data: unknown }) => r.data)).toEqual([expect.objectContaining({ opportunityId: opportunity.id, status: 'pending' })]);
});

it('reaches only catalogued HTTPS endpoints when it runs no app (the hosted gateway)', async () => {
  const store: GatewayStore = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  await store.createWorkspace(ws);
  const manifest = (await crmService()).server.manifest;
  const registration = (endpoint: string) => ({ protocolVersion: 1 as const, appId: 'crm', version: '0.1.0', endpoint, healthCheckUrl: `${endpoint}/health`, manifest });
  await store.putApp({ workspaceId: ws, appId: 'app_crm00001', activeRelease: 'rel_crm0000001', state: 'ready',
    registration: registration('https://e-app-crm00001-rel-1-xyz.a.run.app') }, null);
  const real = globalThis.fetch;
  const outbound: { url: string; headers: Headers }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith('https://')) {
      outbound.push({ url, headers: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)) });
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return real(input, init);
  });
  const gateway = await startDemo({ workspaceId: ws, store, signingKey: gatewayKey, port: 0, host: '127.0.0.1', apps: [], remoteApps: 'https',
    identityToken: async audience => audience.endsWith('.run.app') ? 'google-id-token' : null });
  cleanup.push(() => gateway.stop());
  const { token: bearer, credential } = newCredential({ workspaceId: ws, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: [{ workspaceId: ws, appId: 'app_crm00001', role: 'app-caller' }],
    principal: { orgId: ws, actorId: 'owner', actorType: 'human', roles: [], scopes: ['crm:*', 'relationships:*'] } });
  await store.putCredential(credential, null);
  const list = () => real(`${gateway.workspaceUrl}/api/execute/crm/relationships.account.list`, { method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: '{}' });
  expect((await list()).status).toBe(200);
  expect(outbound).toHaveLength(1);
  expect(new URL(outbound[0]!.url).origin).toBe('https://e-app-crm00001-rel-1-xyz.a.run.app');
  // Cloud Run IAM gets the gateway's identity; the app gets a token only its own key verifies.
  expect(outbound[0]!.headers.get('authorization')).toBe('Bearer google-id-token');
  const appToken = /^Bearer (.+)$/.exec(outbound[0]!.headers.get('x-gateway-auth') ?? '')![1]!;
  const { gatewayJwtVerifier } = await import('@embody/auth');
  await expect(gatewayJwtVerifier({ issuer: 'embody-demo', audience: 'crm', key: Buffer.from(appKey(gatewayKey, 'crm')), algorithms: ['HS256'] }).verify(appToken))
    .resolves.toMatchObject({ orgId: ws });
  await expect(gatewayJwtVerifier({ issuer: 'embody-demo', audience: 'crm', key: gatewayKey, algorithms: ['HS256'] }).verify(appToken)).rejects.toThrow();

  // A plain-HTTP (loopback) endpoint is never called, even when catalogued.
  const app = (await store.snapshot(ws))!.apps[0]!;
  await store.putApp({ ...app, registration: registration('http://127.0.0.1:18082') }, app.revision);
  expect((await list()).status).toBeGreaterThanOrEqual(500);
  expect(outbound).toHaveLength(1);
});

it('finds a remote app in the calling workspace\'s catalog, not only the gateway\'s configured one', async () => {
  const { server } = await crmService();
  const store: GatewayStore = new MemoryGatewayStore({ credentials: {}, allowPrivateEndpoints: true });
  const other = 'ws_other00001';
  await store.createWorkspace(ws);
  await store.createWorkspace(other);
  await store.putApp({ workspaceId: other, appId: 'app_crm00001', activeRelease: 'rel_crm0000001', state: 'ready', registration: server.registration() }, null);
  const gateway = await startDemo({ workspaceId: ws, store, signingKey: gatewayKey, port: 0, host: '127.0.0.1', apps: [], remoteApps: 'any' });
  cleanup.push(() => gateway.stop());
  const { token: bearer, credential } = newCredential({ workspaceId: other, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    grants: [{ workspaceId: other, appId: 'app_crm00001', role: 'app-caller' }],
    principal: { orgId: other, actorId: 'owner', actorType: 'human', roles: [], scopes: ['crm:*', 'relationships:*'] } });
  await store.putCredential(credential, null);
  const response = await fetch(`${gateway.url}/w/${other}/api/execute/crm/relationships.account.list`, { method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: '{}' });
  expect(response.status).toBe(200);
});

it('needs no app database settings for the gateway-only hosted profile', () => {
  const config = readConfig({ GATEWAY_JWT_SECRET: 'a'.repeat(32), DEMO_WORKSPACE_ID: 'ws_demo0001', PLATFORM_DATABASE_URL: 'postgresql://localhost/p' });
  expect(config).toMatchObject({ workspaceId: 'ws_demo0001', platformUrl: 'postgresql://localhost/p', kanbanUrl: undefined });
});
