import { Kernel } from '@embody/core';
import { gatewayJwtVerifier } from '@embody/auth';
import { compileHostPresentation, createHost, type AppDefinition } from '@embody/host';
import { createWorkspaceGateway, FixedWindowRateLimiter, jsonLineAuditSink, type GatewayStore } from '@embody/gateway';
import type { StorageConnection } from '@embody/storage';
import { syncCatalog, type BundledRegistration } from './platform.js';

export interface DemoApp { definition: AppDefinition; storage: StorageConnection; port?: number }
/**
 * Hosted profile: one workspace, bundled loopback app hosts, and a workspace gateway whose
 * credentials and app catalog (including enabled/disabled state) live in the platform store.
 * Routes are prefixed with /w/<workspaceId>. Org id == workspace id for every request.
 */
export async function startDemo(options: {
  apps: DemoApp[]; store: GatewayStore; workspaceId: string; signingKey: Uint8Array;
  issuer?: string; port?: number; host?: string;
}) {
  const issuer = options.issuer ?? 'embody-demo';
  const hosts: { kernel: Kernel; host: ReturnType<typeof createHost>; storage: StorageConnection; endpoint: string }[] = [];
  let gateway: ReturnType<typeof createWorkspaceGateway> | undefined;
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
    await item.storage.transaction(options.workspaceId, async tx => {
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
    const registrations: BundledRegistration[] = [];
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
      registrations.push({ protocolVersion: 1, appId: spec.definition.appId,
        version: spec.definition.version, endpoint: item.endpoint,
        healthCheckUrl: `${item.endpoint}/health`, manifest: presentation.manifest });
    }
    // Registration belongs to this deployment: refresh endpoints/manifests, never app state.
    await syncCatalog(options.store, options.workspaceId, registrations);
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
    gateway = createWorkspaceGateway({ store: options.store,
      token: { issuer, key: options.signingKey, ttlSeconds: 60 },
      limiter: new FixedWindowRateLimiter(120, 60_000),
      audit: jsonLineAuditSink(line => process.stdout.write(line)), fetch: loopbackFetch });
    // MCP POST responses still stream finite tool results. Reject standalone GET
    // event streams so an idle client cannot pin a billed Cloud Run instance.
    gateway.addHook('onRequest', async (request, reply) => {
      if (request.method === 'GET' && /^\/w\/[^/]+\/mcp(?:[/?]|$)/.test(request.url)) {
        reply.header('allow', 'POST, DELETE');
        return reply.code(405).send({ error: 'Use request-bound MCP POST transport' });
      }
    });
    const url = await gateway.listen({ host: options.host ?? '0.0.0.0', port: options.port ?? 8080 });
    return { url, workspaceUrl: `${url}/w/${options.workspaceId}`, stop, hosts };
  } catch (error) { await stop(); throw error; }
}
