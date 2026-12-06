import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { z } from '@embody/core';
import type { Registration } from '@embody/gateway';
import { issueGatewayToken } from '@embody/gateway';
import { appKey, appKeyBytes } from '@embody-apps/platform';
import { createSpecApp, RECORDS_PATH, recordsAudience, SPEC_ENV, type RecordsRequest, type RecordsResult } from '@embody-apps/spec-runtime';
import { specManifest } from '@embody-apps/spec-runtime/serve';
import { dropAppDatabase, provisionAppDatabase } from '@embody-apps/spec-runtime/postgres';
import { runChecks, type DeploymentProvider, type Labels, type SecretRef, type ServiceSpec, type ServiceStatus } from './provider.js';

const secretId = /^[A-Za-z0-9_-]{1,255}$/;
/** An app image in Artifact Registry, by digest (image releases run only immutable images). */
export const artifactImage = /^[a-z0-9-]+-docker\.pkg\.dev\/[a-z0-9-]+\/[a-z0-9._-]+\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/;
/** The route an image app serves its registration on, and that token's audience (see the gateway's standalone.ts). */
export const MANIFEST_PATH = '/embody/manifest';
export const manifestAudience = (appName: string) => `${appName}#manifest`;
/** Env var naming an image service's app; its presence marks an image service. */
const APP_NAME_ENV = 'EMBODY_APP_NAME';
/** One Google Cloud target: where services run and which secrets hold the database admin URL. */
export const gcpTargetSchema = z.object({
  project: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, 'A GCP project id, e.g. my-project'),
  region: z.string().regex(/^[a-z]+-[a-z]+[0-9]{1,2}$/, 'A Cloud Run region, e.g. europe-north1'),
  image: z.string().regex(artifactImage, 'The spec runtime image in Artifact Registry, by digest (…@sha256:…)'),
  runtimeServiceAccount: z.email().describe('The identity published services run as'),
  databaseAdminSecret: z.string().regex(secretId).describe('Secret Manager secret holding the Postgres admin URL'),
  databaseCaSecret: z.string().regex(secretId).optional().describe('Secret holding the database CA (PEM), for managed Postgres such as Supabase'),
  cloudSqlInstance: z.string().regex(/^[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+$/).optional().describe('project:region:instance; services connect over the Cloud SQL socket'),
  impersonate: z.email().optional().describe('Deployer service account to act as (local runs only)'),
});
export type GcpTarget = z.output<typeof gcpTargetSchema>;

/** Everything the provider needs besides its configuration. Tests replace the network parts. */
export interface GcpEnvironment {
  /** The workspace gateway's token settings: services accept only its tokens. */
  readonly gateway: { readonly issuer: string; readonly key: Uint8Array; readonly workspaceId: string };
  /**
   * IAM members allowed to invoke published services: the gateway's own identity (for example
   * `serviceAccount:gateway@…` on Cloud Run, or the developer's `user:…` for the local stack).
   * Services never get `allUsers`; any found is removed.
   */
  readonly invokers?: readonly string[];
  /** A Google ID token for calling a service (its URL is the audience); null when none is needed. */
  readonly identityToken?: (audience: string) => Promise<string | null>;
  /** An OAuth access token for the deployer; defaults to the metadata server or `gcloud`. */
  readonly token?: (target: GcpTarget) => Promise<string>;
  readonly fetch?: typeof fetch;
  readonly apis?: { readonly run?: string; readonly secrets?: string; readonly registry?: (target: GcpTarget) => string };
  /** Postgres steps; default to the spec runtime's provisioning against the admin URL. */
  readonly database?: {
    provision(adminUrl: string, schema: string, password: string, ca?: string, options?: { keepPassword?: boolean }): Promise<string>;
    drop(adminUrl: string, schema: string, ca?: string): Promise<void>;
  };
}

const tokens = new Map<string, { value: string; expires: number }>();
/** The deployer's access token: Cloud Run's metadata server, else `gcloud` (optionally impersonating). */
export async function defaultToken(target: GcpTarget): Promise<string> {
  const key = target.impersonate ?? 'self';
  const cached = tokens.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  let value: string;
  if (process.env['K_SERVICE'] && !target.impersonate) {
    const response = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' } });
    if (!response.ok) throw new Error('The metadata server gave no token');
    value = ((await response.json()) as { access_token: string }).access_token;
  } else {
    value = await new Promise<string>((resolve, reject) => {
      const args = ['auth', 'print-access-token', ...(target.impersonate ? [`--impersonate-service-account=${target.impersonate}`] : [])];
      const child = spawn('gcloud', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', chunk => { out += chunk; });
      child.on('error', () => reject(new Error('gcloud is not installed or not signed in')));
      child.on('close', code => code === 0 && out.trim() ? resolve(out.trim()) : reject(new Error('gcloud could not print an access token; run gcloud auth login')));
    });
  }
  tokens.set(key, { value, expires: Date.now() + 40 * 60_000 });
  return value;
}

class GcpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
/** Cloud Run service ids: lower case, digits and hyphens, at most 49 characters, start with a letter. */
export const runServiceId = (name: string) => `e-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`.slice(0, 49).replace(/-+$/, '');
const secretName = (name: string) => `embody-${name.replace(/[^A-Za-z0-9_-]/g, '-')}`;

/**
 * The `gcp` provider: Cloud Run services from the one spec runtime image, a schema and roles per
 * app in Postgres (Cloud SQL or any external URL), and Secret Manager. Every resource is labelled
 * `embody-app=<id>` and `managed-by=embody`. Starting a service is asynchronous: `run` returns
 * `starting` until Cloud Run reports it ready and `/health` answers.
 */
export function gcpProvider(target: GcpTarget, environment: GcpEnvironment): DeploymentProvider {
  const http = environment.fetch ?? fetch;
  const runApi = environment.apis?.run ?? 'https://run.googleapis.com/v2';
  const secretsApi = environment.apis?.secrets ?? 'https://secretmanager.googleapis.com/v1';
  const token = () => (environment.token ?? defaultToken)(target);
  const parent = `projects/${target.project}/locations/${target.region}`;
  // Each app verifies gateway tokens with its own derived key (see @embody-apps/platform keys.ts).
  const appKeySecret = (catalogId: string) => `${catalogId}-gateway-key`;
  const invokers = environment.invokers ?? [];
  /** Headers for calling a service: its ID token (Cloud Run IAM) when the environment makes one. */
  const invoke = async (uri: string): Promise<Record<string, string>> => {
    const id = await environment.identityToken?.(new URL(uri).origin);
    return id ? { authorization: `Bearer ${id}` } : {};
  };
  const db = environment.database ?? { provision: provisionAppDatabase, drop: dropAppDatabase };

  async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
    const response = await http(url, { method, headers: { authorization: `Bearer ${await token()}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    const data = text ? JSON.parse(text) as { error?: { message?: string } } : {};
    if (!response.ok) throw new GcpError(response.status, `Google Cloud: ${data.error?.message ?? response.statusText}`.slice(0, 400));
    return data as T;
  }
  const missing = (error: unknown) => error instanceof GcpError && error.status === 404;

  // Secret Manager: ids are prefixed `embody-` (the runtime identity may read only those).
  const rawSecret = async (id: string, version = 'latest') => {
    try {
      const { payload } = await call<{ payload: { data: string } }>('GET', `${secretsApi}/projects/${target.project}/secrets/${id}/versions/${version}:access`);
      return Buffer.from(payload.data, 'base64').toString('utf8');
    } catch (error) { if (missing(error)) return null; throw error; }
  };
  const putRaw = async (id: string, value: string, labels: Labels): Promise<SecretRef> => {
    try { await call('GET', `${secretsApi}/projects/${target.project}/secrets/${id}`); }
    catch (error) {
      if (!missing(error)) throw error;
      await call('POST', `${secretsApi}/projects/${target.project}/secrets?secretId=${id}`,
        { replication: { automatic: {} }, labels: { ...labels, 'managed-by': 'embody' } });
    }
    const version = await call<{ name: string }>('POST', `${secretsApi}/projects/${target.project}/secrets/${id}:addVersion`,
      { payload: { data: Buffer.from(value).toString('base64') } });
    return { name: id, version: version.name.split('/').at(-1)! };
  };
  const deleteRaw = async (id: string) => {
    try { await call('DELETE', `${secretsApi}/projects/${target.project}/secrets/${id}`); }
    catch (error) { if (!missing(error)) throw error; }
  };
  const secrets = {
    put: (name: string, value: string, labels: Labels) => putRaw(secretName(name), value, labels).then(ref => ({ ...ref, name })),
    get: (ref: SecretRef) => rawSecret(secretName(ref.name), ref.version),
    delete: (name: string) => deleteRaw(secretName(name)),
  };
  /** The app's own token key, derived from the gateway's key, in its own secret. */
  async function ensureAppKey(catalogId: string, appName: string) {
    if (Buffer.byteLength(environment.gateway.key) < 32) throw new Error('The gateway signing key is too short');
    const value = appKey(environment.gateway.key, appName);
    const stored = await secrets.get({ name: appKeySecret(catalogId) });
    if (stored !== value) await secrets.put(appKeySecret(catalogId), value, { 'embody-app': catalogId });
  }
  const adminDatabase = async () => {
    const url = await rawSecret(target.databaseAdminSecret);
    if (!url) throw new Error(`Secret ${target.databaseAdminSecret} holds no database admin URL`);
    const ca = target.databaseCaSecret ? await rawSecret(target.databaseCaSecret) ?? undefined : undefined;
    return { url, ca };
  };

  // Cloud Run.
  interface RunService {
    uri?: string; labels?: Record<string, string>;
    terminalCondition?: { state?: string; message?: string };
    reconciling?: boolean;
    template?: { containers?: { env?: { name: string; value?: string }[] }[] };
  }
  const serviceUrl = (name: string) => `${runApi}/${parent}/services/${runServiceId(name)}`;
  const getService = async (name: string) => {
    try { return await call<RunService>('GET', serviceUrl(name)); }
    catch (error) { if (missing(error)) return null; throw error; }
  };
  const healthy = async (uri: string) => {
    try { return (await http(`${uri}/health`, { headers: await invoke(uri), signal: AbortSignal.timeout(5000) })).ok; } catch { return false; }
  };
  /**
   * Only the gateway's identity may invoke the service (Cloud Run IAM), and inside it only the
   * gateway's per-app tokens are accepted. Never `allUsers`: an old binding is removed.
   */
  async function allowGatewayCalls(name: string) {
    const policy = await call<{ bindings?: { role: string; members: string[] }[]; etag?: string }>('GET', `${serviceUrl(name)}:getIamPolicy`);
    const others = (policy.bindings ?? []).filter(b => b.role !== 'roles/run.invoker');
    const current = new Set((policy.bindings ?? []).filter(b => b.role === 'roles/run.invoker').flatMap(b => b.members));
    const wanted = new Set(invokers);
    if (current.size === wanted.size && [...wanted].every(m => current.has(m))) return;
    await call('POST', `${serviceUrl(name)}:setIamPolicy`, { policy: { ...policy,
      bindings: [...others, ...(wanted.size ? [{ role: 'roles/run.invoker', members: [...wanted] }] : [])] } });
  }
  const envOf = (service: RunService) => Object.fromEntries((service.template?.containers?.[0]?.env ?? []).map(e => [e.name, e.value ?? '']));
  const registrationAppId = (service: RunService) => {
    const env = envOf(service);
    return env[APP_NAME_ENV] || createSpecApp(env[SPEC_ENV]).appId;
  };
  /** A short-lived gateway token for one of the app's own routes, signed with the app's key. */
  const appToken = (appName: string, audience: string, purpose: string) => issueGatewayToken({ orgId: environment.gateway.workspaceId,
    actorId: 'embody-publish', actorType: 'system', roles: [], scopes: [] }, audience, `${purpose}-${randomBytes(6).toString('hex')}`,
    { issuer: environment.gateway.issuer, key: appKeyBytes(environment.gateway.key, appName), ttlSeconds: 60 });
  /** An image app's registration, from the running build itself (so the catalog holds exactly what runs). */
  async function imageRegistration(service: RunService, appName: string): Promise<Registration> {
    const response = await http(`${service.uri}${MANIFEST_PATH}`, { signal: AbortSignal.timeout(30_000),
      headers: { ...(await invoke(service.uri!)), 'x-gateway-auth': `Bearer ${await appToken(appName, manifestAudience(appName), 'manifest')}` } });
    const body = await response.json().catch(() => ({})) as { appId?: string; version?: string; manifest?: Registration['manifest'] };
    if (!response.ok || !body.manifest || !body.version) throw new Error(`The app did not return its manifest (${response.status})`);
    if (body.appId !== appName) throw new Error(`The image runs "${body.appId}", not "${appName}"`);
    return { protocolVersion: 1, appId: appName, version: body.version, endpoint: service.uri!,
      healthCheckUrl: `${service.uri}/health`, manifest: body.manifest };
  }
  async function registration(service: RunService): Promise<Registration> {
    const env = envOf(service);
    if (env[APP_NAME_ENV]) return imageRegistration(service, env[APP_NAME_ENV]);
    const app = createSpecApp(env[SPEC_ENV], { version: env['EMBODY_APP_VERSION'] || '0.1.0' });
    return { protocolVersion: 1, appId: app.appId, version: app.version, endpoint: service.uri!,
      healthCheckUrl: `${service.uri}/health`, manifest: await specManifest(app) };
  }
  /** Ready means Cloud Run says so and `/health` answers to the gateway's identity. */
  async function describe(name: string, service: RunService | null): Promise<ServiceStatus> {
    if (!service) return { state: 'missing' };
    if (service.labels?.['embody-state'] === 'stopped') return { state: 'stopped' };
    const condition = service.terminalCondition?.state;
    if (condition === 'CONDITION_FAILED') throw new Error(`Cloud Run could not start ${runServiceId(name)}: ${service.terminalCondition?.message ?? 'no reason given'}`);
    if (service.reconciling || condition !== 'CONDITION_SUCCEEDED' || !service.uri) return { state: 'starting' };
    if (!(await healthy(service.uri))) return { state: 'starting', endpoint: service.uri };
    return { state: 'running', endpoint: service.uri };
  }
  const body = (spec: ServiceSpec, catalogId: string) => {
    const labels = { ...spec.labels, 'managed-by': 'embody', 'embody-state': 'running' };
    const ref = (name: string, secret: SecretRef | string) =>
      ({ name, valueSource: { secretKeyRef: { secret: typeof secret === 'string' ? secret : secretName(secret.name), version: 'latest' } } });
    return {
      labels, ingress: 'INGRESS_TRAFFIC_ALL',
      template: {
        labels, serviceAccount: target.runtimeServiceAccount, timeout: '60s', maxInstanceRequestConcurrency: 20,
        scaling: { minInstanceCount: 0, maxInstanceCount: 2 },
        ...(target.cloudSqlInstance ? { volumes: [{ name: 'cloudsql', cloudSqlInstance: { instances: [target.cloudSqlInstance] } }] } : {}),
        containers: [{
          image: spec.kind === 'image' ? spec.image : target.image, ports: [{ containerPort: 8080 }],
          resources: { limits: { cpu: '1', memory: '512Mi' }, cpuIdle: true, startupCpuBoost: true },
          env: [
            ...Object.entries(spec.env).map(([name, value]) => ({ name, value })),
            ...(spec.kind === 'image' ? [{ name: APP_NAME_ENV, value: spec.appName! }] : []),
            { name: 'GATEWAY_JWT_ISSUER', value: environment.gateway.issuer },
            ref('GATEWAY_JWT_SECRET', { name: appKeySecret(catalogId) }),
            ...Object.entries(spec.secrets).map(([name, secret]) => ref(name, secret)),
            ...(target.databaseCaSecret ? [ref('DATABASE_CA', target.databaseCaSecret)] : []),
          ],
          ...(target.cloudSqlInstance ? { volumeMounts: [{ name: 'cloudsql', mountPath: '/cloudsql' }] } : {}),
          startupProbe: { httpGet: { path: '/health', port: 8080 }, periodSeconds: 2, failureThreshold: 30 },
        }],
      },
    };
  };
  const setState = async (name: string, state: 'running' | 'stopped') => {
    const service = await getService(name);
    if (!service || service.labels?.['embody-state'] === state) return;
    await call('PATCH', `${serviceUrl(name)}?updateMask=labels`, { labels: { ...service.labels, 'embody-state': state } });
  };

  const compute = {
    async run(spec: ServiceSpec) {
      const catalogId = spec.labels['embody-app'];
      if (!catalogId) throw new Error('A service needs its embody-app label');
      if (spec.kind === 'image') {
        if (!spec.appName) throw new Error('An image service needs its app name');
        if (!artifactImage.test(spec.image)) throw new Error('An image release needs an Artifact Registry image by digest (…@sha256:…)');
        if (Object.keys(spec.env).some(k => k === APP_NAME_ENV || k.startsWith('GATEWAY_'))) throw new Error('The gateway settings are set by Publish');
      }
      await ensureAppKey(catalogId, spec.kind === 'image' ? spec.appName! : createSpecApp(spec.env[SPEC_ENV]).appId);
      const service = await getService(spec.name);
      if (!service) {
        await call('POST', `${runApi}/${parent}/services?serviceId=${runServiceId(spec.name)}`, body(spec, catalogId));
        return { state: 'starting' as const };
      }
      // A stopped release (kept for rollback) only needs its label back; Cloud Run already scaled it to zero.
      if (service.labels?.['embody-state'] === 'stopped') await setState(spec.name, 'running');
      const current = await getService(spec.name);
      if (current?.terminalCondition?.state === 'CONDITION_SUCCEEDED' && !current.reconciling) await allowGatewayCalls(spec.name);
      return describe(spec.name, current);
    },
    stop: (name: string) => setState(name, 'stopped'),
    async delete(name: string) {
      try { await call('DELETE', serviceUrl(name)); } catch (error) { if (!missing(error)) throw error; }
    },
    async status(name: string) { return describe(name, await getService(name)); },
    async registration(name: string) {
      const service = await getService(name);
      if (!service?.uri) throw new Error('The service has no address yet');
      return registration(service);
    },
    async records(name: string, request: RecordsRequest): Promise<RecordsResult> {
      const service = await getService(name);
      if (!service?.uri) throw new Error('The service has no address yet');
      if (envOf(service)[APP_NAME_ENV]) throw new Error('Image apps keep their own data; Publish does not migrate it');
      const appId = registrationAppId(service);
      const bearer = await appToken(appId, recordsAudience(appId), 'records');
      // Cloud Run's IAM reads `authorization`; the app reads its own token from `x-gateway-auth`.
      const response = await http(`${service.uri}${RECORDS_PATH}`, { method: 'POST', signal: AbortSignal.timeout(60_000),
        headers: { ...(await invoke(service.uri)), 'x-gateway-auth': `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(request) });
      const body = await response.json().catch(() => ({})) as RecordsResult & { error?: { message?: string } };
      if (!response.ok) throw new Error(body.error?.message ?? `The app's records could not be read (${response.status})`);
      return body;
    },
  };

  const database = {
    async provision(app: { key: string; labels: Labels }) {
      const admin = await adminDatabase();
      // A retried step keeps the password running services already use.
      const stored = await secrets.get({ name: `${app.key}-database-url` });
      const password = stored ? decodeURIComponent(new URL(stored).password) : randomBytes(24).toString('hex');
      // A stored secret means the role already has that password: don't reset it (see provisionAppDatabase).
      let runtimeUrl = await db.provision(admin.url, app.key, password, admin.ca, { keepPassword: !!stored });
      if (stored && runtimeUrl === stored) return { kind: 'postgres' as const, schema: app.key, connection: { name: `${app.key}-database-url` } };
      if (target.cloudSqlInstance) {
        // On Cloud Run the runtime connects over the Cloud SQL socket, not the admin's route.
        const url = new URL(runtimeUrl);
        url.hostname = 'localhost';
        url.port = '';
        url.search = `?host=/cloudsql/${target.cloudSqlInstance}`;
        runtimeUrl = url.toString();
      }
      const connection = await secrets.put(`${app.key}-database-url`, runtimeUrl, app.labels);
      return { kind: 'postgres' as const, schema: app.key, connection };
    },
    async drop(key: string) {
      const admin = await adminDatabase();
      await db.drop(admin.url, key, admin.ca);
      await secrets.delete(`${key}-database-url`);
      await secrets.delete(appKeySecret(key));
    },
  };

  return {
    id: `gcp-${target.project}-${target.region}`, label: `Google Cloud (${target.project}, ${target.region})`,
    compute, database, secrets,
    check: () => {
      const probe = `check${randomBytes(5).toString('hex')}`;
      return runChecks([
        ['Credentials', async () => { await token(); return target.impersonate ? `Acting as ${target.impersonate}` : 'Signed in'; }],
        ['Cloud Run', async () => { await call('GET', `${runApi}/${parent}/services?pageSize=1`); return `Can list services in ${target.region}`; }],
        ['Image', async () => {
          const [, location, path] = /^([a-z0-9-]+)-docker\.pkg\.dev\/(.+)@(sha256:[a-f0-9]{64})$/.exec(target.image) ?? [];
          const digest = target.image.split('@')[1]!;
          const registry = environment.apis?.registry?.(target) ?? `https://${location}-docker.pkg.dev`;
          const response = await http(`${registry}/v2/${path}/manifests/${digest}`, { method: 'HEAD',
            headers: { authorization: `Bearer ${await token()}`, accept: 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' } });
          if (!response.ok) throw new Error(`The image is not in Artifact Registry (${response.status})`);
          return 'The spec runtime image exists';
        }],
        ['Secrets', async () => {
          await putRaw(`embody-${probe}`, 'ok', { 'embody-app': 'check' });
          try { if (await rawSecret(`embody-${probe}`) !== 'ok') throw new Error('A test secret could not be read back'); }
          finally { await deleteRaw(`embody-${probe}`); }
          return 'Created, read and deleted a test secret';
        }],
        ['Database', async () => {
          const admin = await adminDatabase();
          const schema = `app_${probe}`;
          try { await db.provision(admin.url, schema, randomBytes(24).toString('hex'), admin.ca); }
          finally { await db.drop(admin.url, schema, admin.ca); }
          return 'Created and dropped a test schema with its roles';
        }],
        ['Deploy dry run', async () => {
          await call('POST', `${runApi}/${parent}/services?serviceId=e-${probe}&validateOnly=true`, body({ name: probe, image: target.image,
            env: { [SPEC_ENV]: '{}' }, secrets: {}, labels: { 'embody-app': 'check' } }, 'check'));
          return 'Cloud Run accepts a service definition';
        }],
      ]);
    },
  };
}
