import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Registration } from '@embody/gateway';
import type { AppDefinition } from '@embody/host';
import { SqliteStorage, type StorageConnection } from '@embody/storage';
import { createSpecApp, loadSpec, runRecordsRequest, SPEC_ENV, specTargets, type RecordsRequest } from '@embody-apps/spec-runtime';
import { runChecks, type DeploymentProvider, type Labels, type SecretRef, type ServiceSpec, type ServiceStatus } from './provider.js';

/** Starts and stops app hosts behind the local gateway, e.g. `startDemo`'s `addApp`/`removeApp`. */
export interface LocalRunner {
  addApp(app: { definition: AppDefinition; storage: StorageConnection }): Promise<Registration>;
  removeApp(endpoint: string): Promise<boolean>;
}
export const LOCAL_IMAGE = 'embody-apps/spec-runtime:local';

/**
 * The `local` target: the spec runtime runs in this process, one host per release, each app on
 * its own SQLite file, behind the local gateway. Secrets live in memory, so a restarted stack
 * starts with no published apps running (publish again to start them).
 */
export function localProvider(options: { dataDir: string; runner: LocalRunner | (() => LocalRunner) }): DeploymentProvider {
  const runner = () => typeof options.runner === 'function' ? options.runner() : options.runner;
  const secrets = new Map<string, { value: string; labels: Labels }>();
  const services = new Map<string, { spec: ServiceSpec; running?: { registration: Registration; storage: StorageConnection } }>();
  const file = (key: string) => join(options.dataDir, `${key.replace(/[^a-zA-Z0-9_-]/g, '')}.sqlite`);
  const status = (name: string): ServiceStatus => {
    const service = services.get(name);
    if (!service) return { state: 'missing' };
    if (!service.running) return { state: 'stopped' };
    return { state: 'running', endpoint: service.running.registration.endpoint };
  };
  const secretStore = {
    async put(name: string, value: string, labels: Labels): Promise<SecretRef> { secrets.set(name, { value, labels }); return { name }; },
    async get(ref: SecretRef) { return secrets.get(ref.name)?.value ?? null; },
    async delete(name: string) { secrets.delete(name); },
  };
  const compute = {
    async run(spec: ServiceSpec) {
      if (spec.kind === 'image') throw new Error('Image releases run on a cloud target; the local stack runs code apps itself');
      const known = services.get(spec.name);
      if (known?.running) return status(spec.name);
      const url = spec.secrets['DATABASE_URL'] && await secretStore.get(spec.secrets['DATABASE_URL']);
      if (!url?.startsWith('file:')) throw new Error('The local target needs a SQLite DATABASE_URL secret');
      const definition = createSpecApp(spec.env[SPEC_ENV], { version: spec.env['EMBODY_APP_VERSION'] ?? '0.1.0' });
      const storage = new SqliteStorage({ filename: url.slice('file:'.length) });
      try {
        await storage.ensureSchema();
        const registration = await runner().addApp({ definition, storage });
        services.set(spec.name, { spec, running: { registration, storage } });
      } catch (error) {
        await storage.close();
        throw error;
      }
      return status(spec.name);
    },
    async stop(name: string) {
      const service = services.get(name);
      if (!service?.running) return;
      const { registration, storage } = service.running;
      services.set(name, { spec: service.spec });
      try { await runner().removeApp(registration.endpoint); } finally { await storage.close(); }
    },
    async delete(name: string) {
      await compute.stop(name);
      services.delete(name);
    },
    async status(name: string) { return status(name); },
    async registration(name: string) {
      const running = services.get(name)?.running;
      if (!running) throw new Error('The service is not running');
      return running.registration;
    },
    async records(name: string, request: RecordsRequest) {
      const service = services.get(name);
      if (!service?.running) throw new Error('The service is not running');
      const entityType = specTargets(loadSpec(service.spec.env[SPEC_ENV])).entity;
      return runRecordsRequest(service.running.storage, entityType, request);
    },
  };
  const database = {
    async provision(app: { key: string; labels: Labels }) {
      await mkdir(options.dataDir, { recursive: true });
      const connection = await secretStore.put(`${app.key}-database-url`, `file:${file(app.key)}`, app.labels);
      return { kind: 'sqlite' as const, schema: app.key, connection };
    },
    async drop(key: string) {
      for (const suffix of ['', '-wal', '-shm', '-journal']) await rm(`${file(key)}${suffix}`, { force: true });
      await secretStore.delete(`${key}-database-url`);
    },
  };
  return {
    id: 'local', label: 'Local', compute, database, secrets: secretStore,
    check: () => runChecks([
      ['Runner', async () => { runner(); return 'The local gateway can add app hosts'; }],
      ['Secrets', async () => {
        await secretStore.put('embody-check', 'ok', { 'embody-app': 'check' });
        if (await secretStore.get({ name: 'embody-check' }) !== 'ok') throw new Error('A secret could not be read back');
        await secretStore.delete('embody-check');
      }],
      ['Database', async () => {
        const info = await database.provision({ key: 'embody-check', labels: { 'embody-app': 'check' } });
        const storage = new SqliteStorage({ filename: file('embody-check') });
        try { await storage.ensureSchema(); } finally { await storage.close(); await database.drop(info.schema); }
      }],
    ]),
  };
}
