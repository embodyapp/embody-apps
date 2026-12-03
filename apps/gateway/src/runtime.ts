import { randomBytes } from 'node:crypto';
import { Kernel } from '@embody/core';
import { gatewayJwtVerifier } from '@embody/auth';
import { compileHostPresentation, createHost, type AppDefinition } from '@embody/host';
import { AuthChain, GatewayRegistry, apiKeyProvider, createGateway, FixedWindowRateLimiter, jsonLineAuditSink, type ApiKeyRecord } from '@embody/gateway';
import type { StorageConnection } from '@embody/storage';

export interface DemoApp { definition: AppDefinition; storage: StorageConnection; port?: number }
export async function startDemo(options: {
  apps: DemoApp[]; orgId: string; records: ApiKeyRecord[]; signingKey: Uint8Array;
  issuer?: string; port?: number; host?: string;
}) {
  const issuer = options.issuer ?? 'embody-demo';
  const hosts: { kernel: Kernel; host: ReturnType<typeof createHost>; storage: StorageConnection; endpoint: string }[] = [];
  let gateway: ReturnType<typeof createGateway> | undefined;
  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    await gateway?.close();
    for (const item of [...hosts].reverse()) {
      try { await item.host.stop(); } finally { await item.kernel.stop(); }
    }
  }
  // Run durable local events during requests, never on an idle CPU timer. The
  // demo has one organization; PostgreSQL RLS remains enabled for every operation.
  async function drain(item: typeof hosts[number]) {
    await item.storage.transaction(options.orgId, async tx => {
      const pending = await tx.outbox.list({ status: 'pending', limit: 100 });
      for (const event of pending) {
        if (Date.parse(event.scheduledAt) > Date.now()) continue;
        await item.kernel.handleEvent({ id: event.id, name: event.eventName,
          orgId: event.orgId,
          payload: event.payload, occurredAt: event.occurredAt }, tx);
        await tx.outbox.complete(event.id);
      }
    });
  }
  try {
    const registrations = [];
    for (const spec of options.apps) {
      const kernel = new Kernel({ plugins: spec.definition.plugins, storage: spec.storage });
      await kernel.boot();
      const presentation = compileHostPresentation(spec.definition, kernel.manifest);
      if (Object.keys(kernel.manifest.workflows ?? {}).length) throw new Error('Demo launcher requires a request-bound workflow runner before enabling workflows');
      const host = createHost({ kernel, appId: spec.definition.appId, version: spec.definition.version,
        environment: 'production', presentation,
        verifier: gatewayJwtVerifier({ issuer, audience: spec.definition.appId, key: options.signingKey,
          algorithms: ['HS256'], maxTokenAgeSeconds: 60 }) });
      const item = { kernel, host, storage: spec.storage, endpoint: '' };
      hosts.push(item);
      await host.start();
      item.endpoint = await host.app.listen({ host: '127.0.0.1', port: spec.port ?? 0 });
      registrations.push({ protocolVersion: 1 as const, appId: spec.definition.appId,
        version: spec.definition.version, endpoint: item.endpoint,
        healthCheckUrl: `${item.endpoint}/health`, manifest: presentation.manifest });
    }
    const credentials = Object.fromEntries(registrations.map(app => [app.appId, randomBytes(32).toString('hex')]));
    // Fixed process-local catalog: no remote registrations, TTL heartbeat, or timer.
    const registry = new GatewayRegistry({ credentials, allowPrivateEndpoints: true,
      allowedOrigins: hosts.map(item => item.endpoint), ttlMs: Number.MAX_SAFE_INTEGER });
    for (const registration of registrations) registry.register(registration, credentials[registration.appId]);
    const loopbackFetch: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const item = hosts.find(candidate => candidate.endpoint === url.origin);
      if (!item) throw new Error('Gateway target is not a bundled application');
      const executing = url.pathname === '/execute' || url.pathname === '/execute/stream';
      if (executing) await drain(item);
      const response = await fetch(input, init);
      if (!executing) return response;
      // Buffer this demo's finite action stream so local outbox work finishes
      // before the gateway returns its terminal result to MCP/CLI clients.
      const body = await response.arrayBuffer();
      if (body.byteLength > 2_097_152) throw new Error('Demo action response is too large');
      await drain(item);
      return new Response(body, { status: response.status, headers: response.headers });
    };
    gateway = createGateway({ registry, registrationRoutes: false, environment: 'production',
      auth: new AuthChain([apiKeyProvider(options.records)]),
      token: { issuer, key: options.signingKey, ttlSeconds: 60 },
      limiter: new FixedWindowRateLimiter(120, 60_000),
      audit: jsonLineAuditSink(line => process.stdout.write(line)), fetch: loopbackFetch });
    gateway.get('/health', () => ({ live: true, ready: true }));
    // MCP POST responses still stream finite tool results. Reject standalone GET
    // event streams so an idle client cannot pin a billed Cloud Run instance.
    gateway.addHook('onRequest', async (request, reply) => {
      if (request.method === 'GET' && /^\/mcp(?:\/|$)/.test(request.url)) {
        reply.header('allow', 'POST, DELETE');
        return reply.code(405).send({ error: 'Use request-bound MCP POST transport' });
      }
    });
    const url = await gateway.listen({ host: options.host ?? '0.0.0.0', port: options.port ?? 8080 });
    return { url, stop, hosts };
  } catch (error) { await stop(); throw error; }
}
