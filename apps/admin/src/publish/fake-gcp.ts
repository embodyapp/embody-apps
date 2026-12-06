// A fake of Cloud Run v2, Secret Manager and Artifact Registry for the provider and publish tests.
import { expect } from 'vitest';
import { createHmac } from 'node:crypto';
import type { Registration } from '@embody/gateway';
import { appKeyBytes } from '@embody-apps/platform';
import type { GcpEnvironment, GcpTarget } from './providers/gcp.js';

export const GATEWAY = 'serviceAccount:gateway@embody-test.iam.gserviceaccount.com';

export const digest = 'a'.repeat(64);
export const config: GcpTarget = {
  project: 'embody-test', region: 'europe-north1',
  image: `us-central1-docker.pkg.dev/embody-test/embody/spec-runtime@sha256:${digest}`,
  runtimeServiceAccount: 'embody-app-runtime@embody-test.iam.gserviceaccount.com',
  databaseAdminSecret: 'embody-db-admin', databaseCaSecret: 'embody-db-ca',
};

/** Just enough of Cloud Run v2, Secret Manager and Artifact Registry, in memory. */
/** `manifests`: what image services (by app name) serve on /embody/manifest. */
export function fakeGcp(manifests: Record<string, Registration['manifest']> = {}) {
  const services = new Map<string, { body: any; labels: Record<string, string>; polls: number; invokers: string[] }>();
  const secrets = new Map<string, { labels: Record<string, string>; versions: string[] }>();
  const databases = { provisioned: new Set<string>(), dropped: [] as string[], keptPassword: [] as boolean[] };
  let failImage = false;
  const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (url.hostname.endsWith('.run.app')) {
      const service = [...services.values()].find(s => url.hostname.startsWith(s.body.id));
      // Cloud Run IAM: only an invoker's ID token gets through.
      const allowed = service?.invokers.includes('allUsers') || (service?.invokers.includes(GATEWAY) && new Headers(init.headers).get('authorization') === 'Bearer id-token');
      if (allowed && url.pathname === '/embody/manifest') {
        // An image app: answers only a token for its manifest route, signed with its own key.
        const appName = service!.body.template.containers[0].env.find((e: any) => e.name === 'EMBODY_APP_NAME')?.value as string;
        const token = /^Bearer (.+)$/.exec(new Headers(init.headers).get('x-gateway-auth') ?? '')?.[1] ?? '';
        const [header, payload, signature] = token.split('.');
        const signed = !!payload && createHmac('sha256', appKeyBytes(environment.gateway.key, appName)).update(`${header}.${payload}`).digest('base64url') === signature;
        const claims = signed ? JSON.parse(Buffer.from(payload!, 'base64url').toString()) as { aud?: string | string[] } : {};
        const verified = signed && [claims.aud].flat().includes(`${appName}#manifest`);
        if (!verified || !manifests[appName]) return new Response('{}', { status: 401 });
        return json(200, { appId: appName, version: '0.2.0', manifest: manifests[appName] });
      }
      return new Response('{}', { status: allowed && url.pathname === '/health' ? 200 : 403 });
    }
    if (url.hostname.endsWith('-docker.pkg.dev')) return new Response(null, { status: failImage ? 404 : 200 });
    if (new Headers(init.headers).get('authorization') !== 'Bearer test-token') return json(401, { error: { message: 'no token' } });
    let m = /^\/v2\/projects\/[^/]+\/locations\/[^/]+\/services(?:\/([^/:]+))?(?::(\w+))?$/.exec(url.pathname);
    if (url.hostname === 'run.googleapis.com' && m) {
      const [, id, verb] = m;
      if (!id && method === 'GET') return json(200, { services: [] });
      if (!id && method === 'POST') {
        const serviceId = url.searchParams.get('serviceId')!;
        if (url.searchParams.get('validateOnly') === 'true') return json(200, { name: 'operations/validate' });
        if (services.has(serviceId)) return json(409, { error: { message: 'exists' } });
        services.set(serviceId, { body: { ...body, id: serviceId }, labels: body.labels, polls: 0, invokers: [] });
        return json(200, { name: `operations/${serviceId}` });
      }
      const service = services.get(id!);
      if (!service) return json(404, { error: { message: 'Service not found' } });
      if (verb === 'getIamPolicy') return json(200, service.invokers.length ? { bindings: [{ role: 'roles/run.invoker', members: service.invokers }] } : {});
      if (verb === 'setIamPolicy') { service.invokers = body.policy.bindings.filter((b: any) => b.role === 'roles/run.invoker').flatMap((b: any) => b.members); return json(200, body.policy); }
      if (method === 'DELETE') { services.delete(id!); return json(200, { name: `operations/delete-${id}` }); }
      if (method === 'PATCH') { service.labels = body.labels; return json(200, {}); }
      // A new service becomes ready on the third look.
      const ready = ++service.polls >= 3;
      return json(200, { labels: service.labels, template: service.body.template, reconciling: !ready,
        terminalCondition: { state: ready ? 'CONDITION_SUCCEEDED' : 'CONDITION_PENDING' },
        ...(ready ? { uri: `https://${id}-xyz.a.run.app` } : {}) });
    }
    m = /^\/v1\/projects\/[^/]+\/secrets(?:\/([^/:]+))?(?::addVersion|\/versions\/(\w+):access)?$/.exec(url.pathname);
    if (url.hostname === 'secretmanager.googleapis.com' && m) {
      const [, id, version] = m;
      if (!id && method === 'POST') { secrets.set(url.searchParams.get('secretId')!, { labels: body.labels, versions: [] }); return json(200, {}); }
      const secret = secrets.get(id!);
      if (!secret) return json(404, { error: { message: 'Secret not found' } });
      if (url.pathname.endsWith(':addVersion')) { secret.versions.push(body.payload.data); return json(200, { name: `${id}/versions/${secret.versions.length}` }); }
      if (version) {
        const data = version === 'latest' ? secret.versions.at(-1) : secret.versions[Number(version) - 1];
        return data === undefined ? json(404, { error: { message: 'No version' } }) : json(200, { payload: { data } });
      }
      if (method === 'DELETE') { secrets.delete(id!); return json(200, {}); }
      return json(200, { labels: secret.labels });
    }
    return json(404, { error: { message: `No fake for ${method} ${url}` } });
  };
  const seedSecret = (id: string, value: string) => secrets.set(id, { labels: {}, versions: [Buffer.from(value).toString('base64')] });
  seedSecret('embody-db-admin', 'postgresql://postgres.ref:admin@db.example.com:5432/postgres');
  seedSecret('embody-db-ca', '-----BEGIN CERTIFICATE-----');
  const environment: GcpEnvironment = {
    gateway: { issuer: 'embody-test', key: Buffer.from('k'.repeat(64)), workspaceId: 'ws_gcp000001' },
    token: async () => 'test-token', fetch, invokers: [GATEWAY], identityToken: async () => 'id-token',
    database: {
      async provision(adminUrl, schema, password, _ca, options) {
        expect(adminUrl).toContain('db.example.com');
        if (!schema.startsWith('app_check')) databases.keptPassword.push(!!options?.keepPassword);
        databases.provisioned.add(schema);
        return `postgresql://${schema}_runtime.ref:${password}@db.example.com:5432/postgres`;
      },
      async drop(_adminUrl, schema) { databases.provisioned.delete(schema); databases.dropped.push(schema); },
    },
  };
  const secretValue = (id: string) => Buffer.from(secrets.get(id)!.versions.at(-1)!, 'base64').toString();
  return { environment, services, secrets, databases, secretValue, failImage: (on: boolean) => { failImage = on; } };
}

