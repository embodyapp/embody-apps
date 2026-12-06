import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { issueGatewayToken } from '@embody/gateway';
import { createSpecApp } from './app.js';
import { specManifest, startSpecServer } from './serve.js';
import { dropAppDatabase, provisionAppDatabase } from './postgres.js';
import { TEMPLATES } from './templates.js';

const secret = randomBytes(32).toString('hex');
const issuer = 'embody-test';
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

const principal = { orgId: 'ws_spec00001', actorId: 'owner', actorType: 'human' as const, roles: [], scopes: ['bookings:*'] };
async function execute(url: string, target: string, input: object, audience = 'bookings', key = secret) {
  const token = await issueGatewayToken(principal, audience, 'req-1', { issuer, key: Buffer.from(key), ttlSeconds: 60 });
  const response = await fetch(`${url}/execute`, { method: 'POST',
    headers: { "x-gateway-auth": `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ protocolVersion: 1, target, input }) });
  return { status: response.status, body: await response.json() as any };
}
const baseEnv = { EMBODY_APP_SPEC: JSON.stringify(TEMPLATES.bookings), GATEWAY_JWT_ISSUER: issuer, GATEWAY_JWT_SECRET: secret, PORT: '0' };

it('serves a spec app that accepts only the gateway\'s tokens, and serves the manifest it registers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spec-serve-'));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const server = await startSpecServer({ ...baseEnv, DATABASE_FILE: join(dir, 'app.sqlite') });
  cleanup.push(() => server.stop());
  expect((await fetch(`${server.url}/health`)).status).toBe(200);
  expect(await execute(server.url, 'bookings.seed', {})).toMatchObject({ status: 200, body: { created: 3 } });
  expect((await execute(server.url, 'bookings.booking.list', {})).body.rows).toHaveLength(3);
  expect((await execute(server.url, 'bookings.seed', {}, 'kanban')).status).toBe(401);
  expect((await execute(server.url, 'bookings.seed', {}, 'bookings', randomBytes(32).toString('hex'))).status).toBe(401);
  // The admin computes the registration without calling the service; it must match what it serves.
  expect(await specManifest(createSpecApp(TEMPLATES.bookings))).toEqual(server.manifest);
  await expect(startSpecServer({ ...baseEnv, GATEWAY_JWT_SECRET: 'short' })).rejects.toThrow('32+ bytes');
});

const adminUrl = process.env.EMBODY_TEST_PG_URL;
it.skipIf(!adminUrl)('provisions an app schema with a restricted runtime role, serves from it, and drops it', async () => {
  const url = new URL(adminUrl!);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Use a disposable loopback PostgreSQL database');
  const schema = `app_${randomBytes(6).toString('hex')}`;
  cleanup.push(() => dropAppDatabase(adminUrl!, schema));
  const runtimeUrl = await provisionAppDatabase(adminUrl!, schema, 'first-password');
  // Idempotent, and a new password replaces the old one.
  const again = await provisionAppDatabase(adminUrl!, schema, 'second-password');
  expect(new URL(again).username).toBe(`${schema}_runtime`);
  expect(new URL(runtimeUrl).password).toBe('first-password');

  const server = await startSpecServer({ ...baseEnv, DATABASE_URL: again, DATABASE_SCHEMA: schema });
  cleanup.push(() => server.stop());
  expect((await execute(server.url, 'bookings.seed', {})).body).toEqual({ created: 3 });
  const rows = (await execute(server.url, 'bookings.booking.list', {})).body.rows as Record<string, string>[];
  const scheduled = rows.find(r => r['status'] === 'scheduled')!;
  expect((await execute(server.url, 'bookings.confirm', { id: scheduled.id })).body).toMatchObject({ status: 'confirmed' });

  // The runtime role can't do more than its rows: no DDL, and not with another schema's name.
  const runtime = new pg.Client({ connectionString: again });
  await runtime.connect();
  try {
    await expect(runtime.query('CREATE TABLE intruder (id int)')).rejects.toThrow();
    const { rows: [role] } = await runtime.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
  } finally { await runtime.end(); }
  await expect(startSpecServer({ ...baseEnv, DATABASE_URL: again, DATABASE_SCHEMA: 'app_otherschema1' })).rejects.toThrow();

  await server.stop();
  await dropAppDatabase(adminUrl!, schema);
  await dropAppDatabase(adminUrl!, schema); // idempotent
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    expect((await admin.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema])).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM pg_roles WHERE rolname LIKE $1', [`${schema}%`])).rowCount).toBe(0);
  } finally { await admin.end(); }
});
