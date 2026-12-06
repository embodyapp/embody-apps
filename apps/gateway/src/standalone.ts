import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Kernel, stableStringify } from '@embody/core';
import { gatewayJwtVerifier, type AppAuthVerifier } from '@embody/auth';
import { compileHostPresentation, createHost, type AppDefinition } from '@embody/host';
import type { StorageConnection } from '@embody/storage';
import { sha256 } from '@embody-apps/platform';
import { queueTransactions } from './runtime.js';

/** The route a deployer reads a running app's registration from (gateway-signed, see below). */
export const MANIFEST_PATH = '/embody/manifest';
/** Token audience for the manifest route: a call token for the app itself is not accepted there. */
export const manifestAudience = (appName: string) => `${appName}#manifest`;

const bearer = (value: string | string[] | undefined) =>
  /^Bearer (.+)$/.exec(typeof value === 'string' ? value : '')?.[1] ?? '';

/**
 * One code app (Kanban, CRM, Admin) as its own service, behind a workspace gateway it does not
 * share a process with (a Cloud Run service per app):
 *
 * - Only the gateway's short-lived tokens for this app are accepted (`gatewayJwtVerifier`, audience =
 *   the app name, key = this app's own derived key). On Cloud Run the `authorization` header carries
 *   the gateway's Google ID token (IAM), and the app token travels in `x-gateway-auth`.
 * - The outbox runs during requests, never on an idle timer (Cloud Run throttles CPU between
 *   requests): before each action, and again after it and before its response ends, so events
 *   such as CRM's `sales.opportunity.won` are handled before the caller sees the result. Each
 *   drain runs for the caller's workspace (the verified token's org), with RLS as always.
 * - `GET /embody/manifest` returns the registration the gateway should hold for this build
 *   (gateway-signed token with audience `<app>#manifest`), so Publish registers exactly what runs.
 */
export async function startAppServer(options: {
  definition: AppDefinition; storage: StorageConnection;
  /** The gateway's token issuer and this app's own key (`appKey(gatewayKey, appName)`). */
  issuer: string; key: Uint8Array;
  port?: number; host?: string;
  /** Endpoint the registration names; defaults to the listening URL (Cloud Run: the service URL). */
  publicUrl?: string;
}) {
  const storage = queueTransactions(options.storage);
  const kernel = new Kernel({ plugins: options.definition.plugins, storage });
  await kernel.boot();
  if (Object.keys(kernel.manifest.workflows ?? {}).length) {
    await kernel.stop();
    throw new Error('Standalone app hosts need a request-bound workflow runner before enabling workflows');
  }
  const name = options.definition.appId;
  const version = options.definition.version;
  const presentation = compileHostPresentation(options.definition, kernel.manifest);
  const verifier = (audience: string): AppAuthVerifier => gatewayJwtVerifier({ issuer: options.issuer, audience, key: options.key,
    algorithms: ['HS256'], maxTokenAgeSeconds: 60 });
  const calls = verifier(name);
  const manifestCalls = verifier(manifestAudience(name));
  const host = createHost({ kernel, appId: name, version, environment: 'production', presentation, verifier: calls });
  host.app.get(MANIFEST_PATH, async (request, reply) => {
    try { await manifestCalls.verify(bearer(request.headers['x-gateway-auth'])); }
    catch { return reply.code(401).send({ error: { message: 'Not allowed' } }); }
    return { appId: name, version, manifest: presentation.manifest, manifestHash: sha256(stableStringify(presentation.manifest)) };
  });

  /** Runs due outbox events of one workspace, in one transaction. Failures are retried later. */
  async function drain(orgId: string) {
    await storage.transaction(orgId, async tx => {
      const pending = await tx.outbox.list({ status: 'pending', limit: 100 });
      for (const event of pending) {
        if (Date.parse(event.scheduledAt) > Date.now()) continue;
        await kernel.handleEvent({ id: event.id, name: event.eventName, orgId: event.orgId,
          payload: event.payload, occurredAt: event.occurredAt }, tx);
        await tx.outbox.complete(event.id);
      }
    });
  }
  const drainQuietly = (orgId: string) => drain(orgId).catch(error => {
    console.error(`${name}: outbox drain failed, retried on a later request: ${(error as Error).message}`);
  });

  await host.start();
  await host.app.ready();
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = (request.url ?? '').split('?')[0];
    const executing = request.method === 'POST' && (path === '/execute' || path === '/execute/stream');
    if (!executing) return host.app.routing(request, response);
    void (async () => {
      // Only a verified gateway call runs outbox work; the host verifies the same token again.
      const orgId = await calls.verify(bearer(request.headers['x-gateway-auth'])).then(p => p.orgId, () => null);
      if (!orgId) return host.app.routing(request, response);
      await drainQuietly(orgId);
      // Hold the end of the response until the events this action produced have run.
      const end = response.end.bind(response) as (...args: unknown[]) => ServerResponse;
      response.end = ((...args: unknown[]) => {
        void drainQuietly(orgId).finally(() => end(...args));
        return response;
      }) as typeof response.end;
      host.app.routing(request, response);
    })().catch(() => { if (!response.headersSent) response.writeHead(500).end(); });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 8080, options.host ?? '127.0.0.1', () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : options.port ?? 8080;
  const url = options.publicUrl ?? `http://${!options.host || options.host === '0.0.0.0' ? '127.0.0.1' : options.host}:${port}`;
  let stopped = false;
  return {
    url, name, version, manifest: presentation.manifest, drain,
    registration: () => ({ protocolVersion: 1 as const, appId: name, version, endpoint: url, healthCheckUrl: `${url}/health`,
      manifest: presentation.manifest }),
    async stop() {
      if (stopped) return;
      stopped = true;
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
      try { await host.stop(); } finally { await kernel.stop(); }
    },
  };
}
