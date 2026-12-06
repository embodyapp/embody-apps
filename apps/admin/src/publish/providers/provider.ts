import type { Registration } from '@embody/gateway';
import type { RecordsRequest, RecordsResult } from '@embody-apps/spec-runtime';

/**
 * Where published apps run. A provider is three independent parts, so a cloud's compute can be
 * paired with another database (for example Cloud Run with an external Postgres URL):
 *
 * - `compute` runs the one shared spec-runtime image as a service per release;
 * - `database` gives each app its own schema with a migration role and a runtime role;
 * - `secrets` keeps connection strings and keys out of service definitions.
 *
 * Every per-app resource is named from the catalog app id and labelled `embody-app=<id>`, so
 * cleanup can find everything an app left behind. All operations are idempotent: a step that
 * is retried after a crash finds what the first attempt made and carries on.
 * See docs/publish-and-clouds.md.
 */
export interface DeploymentProvider {
  /** Stable id stored on deployments, e.g. `local`, `gcp`. */
  readonly id: string;
  /** Shown to people, e.g. "Local", "Google Cloud (my-project)". */
  readonly label: string;
  readonly compute: ComputeProvider;
  readonly database: DatabaseProvider;
  readonly secrets: SecretStore;
  /** Dry run proving every part works before the target may be used for publishing. */
  check(): Promise<ConnectionCheck>;
}

/** `embody-app=<catalog app id>` plus provider-specific labels. */
export type Labels = Readonly<Record<string, string>>;
export const appLabels = (appId: string): Labels => ({ 'embody-app': appId });

export interface ServiceSpec {
  /** Unique per release, e.g. `app_ab12cd34ef-rel_9x8y7z6w5v`. Running it twice is a no-op. */
  readonly name: string;
  /**
   * `spec` (default): the one shared spec runtime image, configured by `EMBODY_APP_SPEC`.
   * `image`: the app's own image (a code app such as Kanban), by digest, named `appName` in the
   * gateway; its registration is read from the running service (`GET /embody/manifest`).
   */
  readonly kind?: 'spec' | 'image';
  /** The app's name in the gateway, for `image` services (its token key is derived from it). */
  readonly appName?: string;
  /** Spec services: the spec runtime image (the target's, in clouds). Image services: the app's image digest. */
  readonly image: string;
  /** Plain configuration, including `EMBODY_APP_SPEC`. Never secrets. */
  readonly env: Readonly<Record<string, string>>;
  /** Environment variable name → secret, resolved by the platform when the service starts. */
  readonly secrets: Readonly<Record<string, SecretRef>>;
  readonly labels: Labels;
}
export interface ServiceStatus {
  /** `starting`: created or waking up, not healthy yet; ask again later. */
  readonly state: 'running' | 'starting' | 'stopped' | 'missing';
  readonly endpoint?: string;
}
export interface ComputeProvider {
  /**
   * Creates or starts the service. Returns at once: `starting` until it is healthy, then
   * `running`. Calling it again is how a caller waits (each call is cheap and idempotent).
   */
  run(service: ServiceSpec): Promise<ServiceStatus>;
  /** Scales it to zero but keeps it, so a rollback can start it again. */
  stop(name: string): Promise<void>;
  /** Removes it for good. Deleting a missing service succeeds. */
  delete(name: string): Promise<void>;
  /** Has no side effects. */
  status(name: string): Promise<ServiceStatus>;
  /** What the gateway registers for a running service: endpoint, health check and manifest. */
  registration(name: string): Promise<Registration>;
  /**
   * Counts a running release's records, or applies a version's data migration in one
   * transaction, on the release's own database connection (not through the app's actions).
   */
  records(name: string, request: RecordsRequest): Promise<RecordsResult>;
}

export interface DatabaseInfo {
  readonly kind: 'sqlite' | 'postgres';
  /** Schema (Postgres) or file stem (SQLite) owned by this app only. */
  readonly schema: string;
  /** Secret holding the runtime role's connection URL; the migration role's stays with the provider. */
  readonly connection: SecretRef;
}
export interface DatabaseProvider {
  /** Creates the app's schema, its migration (owner) and runtime roles, and runs migrations. */
  provision(app: { readonly key: string; readonly labels: Labels }): Promise<DatabaseInfo>;
  /** Drops the schema and both roles, and deletes the connection secret. */
  drop(key: string): Promise<void>;
}

export interface SecretRef { readonly name: string; readonly version?: string }
export interface SecretStore {
  put(name: string, value: string, labels: Labels): Promise<SecretRef>;
  get(ref: SecretRef): Promise<string | null>;
  delete(name: string): Promise<void>;
}

export interface ConnectionCheck {
  readonly ok: boolean;
  readonly steps: readonly { readonly name: string; readonly ok: boolean; readonly detail?: string }[];
}

/** Runs named check steps in order and stops at the first failure. */
export async function runChecks(steps: readonly [string, () => Promise<string | void>][]): Promise<ConnectionCheck> {
  const results: { name: string; ok: boolean; detail?: string }[] = [];
  for (const [name, step] of steps) {
    try {
      const detail = await step();
      results.push({ name, ok: true, ...(detail ? { detail } : {}) });
    } catch (error) {
      results.push({ name, ok: false, detail: (error as Error).message });
      return { ok: false, steps: results };
    }
  }
  return { ok: true, steps: results };
}
