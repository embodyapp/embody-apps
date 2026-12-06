import { Kernel, type AppManifest } from '@embody/core';
import { gatewayJwtVerifier } from '@embody/auth';
import { compileHostPresentation, createHost, OutboxWorker } from '@embody/host';
import { SqliteStorage, type StorageConnection } from '@embody/storage';
import { createSpecApp, SPEC_ENV, SPEC_RUNTIME_VERSION, specTargets, loadSpec, type SpecApp } from './app.js';
import { RECORDS_PATH, recordsAudience, RecordsRequestSchema, runRecordsRequest } from './records.js';
import { openRuntimeStorage } from './postgres.js';

/** What the gateway registers for a spec app; the same for every host running that spec. */
export async function specManifest(app: SpecApp): Promise<AppManifest> {
  const storage = new SqliteStorage({ filename: ':memory:' });
  await storage.ensureSchema();
  const kernel = new Kernel({ plugins: app.plugins, storage });
  try {
    await kernel.boot();
    return compileHostPresentation(app, kernel.manifest).manifest;
  } finally { await kernel.stop(); await storage.close(); }
}

/**
 * Runs one spec app behind a workspace gateway (the spec runtime image's job):
 * - `EMBODY_APP_SPEC` (JSON) and `EMBODY_APP_VERSION`;
 * - `GATEWAY_JWT_ISSUER` and `GATEWAY_JWT_SECRET`: only the gateway's short-lived tokens are accepted;
 * - `DATABASE_URL` + `DATABASE_SCHEMA` (+ optional `DATABASE_CA`, PEM) for Postgres as the app's
 *   runtime role, or `DATABASE_FILE` for SQLite;
 * - `PORT` (Cloud Run sets it).
 */
export async function startSpecServer(env: NodeJS.ProcessEnv = process.env, options: { host?: string } = {}) {
  const app = createSpecApp(env[SPEC_ENV], { version: env['EMBODY_APP_VERSION'] || SPEC_RUNTIME_VERSION });
  const issuer = env['GATEWAY_JWT_ISSUER'];
  const secret = env['GATEWAY_JWT_SECRET'];
  if (!issuer || !secret || Buffer.byteLength(secret) < 32) throw new Error('GATEWAY_JWT_ISSUER and a GATEWAY_JWT_SECRET of 32+ bytes are required');
  let storage: StorageConnection;
  if (env['DATABASE_URL']) {
    storage = await openRuntimeStorage(env['DATABASE_URL'], env['DATABASE_SCHEMA'] ?? '', env['DATABASE_CA'] || undefined);
  } else {
    storage = new SqliteStorage({ filename: env['DATABASE_FILE'] || `.embody/${app.appId}.sqlite` });
    await storage.ensureSchema();
  }
  const kernel = new Kernel({ plugins: app.plugins, storage });
  await kernel.boot();
  const presentation = compileHostPresentation(app, kernel.manifest);
  const host = createHost({ kernel, appId: app.appId, version: app.version, environment: 'production', presentation,
    verifier: gatewayJwtVerifier({ issuer, audience: app.appId, key: Buffer.from(secret), algorithms: ['HS256'], maxTokenAgeSeconds: 60 }) });
  const outbox = new OutboxWorker({ storage, kernel, producerAppId: app.appId, maxAttempts: 5 });
  // Publishing's record counts and data migrations, with tokens only the gateway's key can sign.
  const records = gatewayJwtVerifier({ issuer, audience: recordsAudience(app.appId), key: Buffer.from(secret), algorithms: ['HS256'], maxTokenAgeSeconds: 60 });
  const entityType = specTargets(loadSpec(env[SPEC_ENV])).entity;
  host.app.post(RECORDS_PATH, async (request, reply) => {
    // `x-gateway-auth`, like every gateway call (on Cloud Run, `authorization` carries the IAM token).
    const header = request.headers['x-gateway-auth'];
    const token = /^Bearer (.+)$/.exec((typeof header === 'string' ? header : undefined) ?? request.headers.authorization ?? '')?.[1];
    try { await records.verify(token ?? ''); } catch { return reply.code(401).send({ error: { message: 'Not allowed' } }); }
    const parsed = RecordsRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: { message: parsed.error.message } });
    try { return await runRecordsRequest(storage, entityType, parsed.data); }
    catch (error) { return reply.code(409).send({ error: { message: (error as Error).message } }); }
  });
  await host.start();
  const url = await host.app.listen({ host: options.host ?? '127.0.0.1', port: Number(env['PORT'] ?? 8080) });
  await outbox.start();
  let stopped = false;
  return {
    url, appId: app.appId, manifest: presentation.manifest,
    async stop() {
      if (stopped) return;
      stopped = true;
      await outbox.stop();
      try { await host.stop(); } finally { await kernel.stop(); await storage.close(); }
    },
  };
}
