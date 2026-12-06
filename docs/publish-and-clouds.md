# Publish: from Builder draft to running app, locally and on GCP, AWS and Azure

Status: built: the spec runtime (and its image), the `local` target, the **Google Cloud** target
(`apps/admin/src/publish/providers/gcp.ts`, `infra/gcp`), the `publish` plugin, Settings → Publish targets and
the Builder's Publish UI. AWS and Azure are designed here and not built yet.

## What Publish means

A Builder draft is a spec: one record type, field roles, buttons that set a choice field, a list
or card view (`apps/spec-runtime/src/spec.ts`). Publishing it makes a real app in the workspace,
listed in Library, usable in Chat and over MCP like Kanban or CRM.

- **No per-app build.** One shared image, the *spec runtime* (`apps/spec-runtime`), reads a spec at
  boot (`EMBODY_APP_SPEC`, JSON) and becomes that app: the spec's entity with generated CRUD
  (`<app>.<entity>Record.*`), one action per button that refuses outside the button's `showWhen`, a
  read action (`<app>.<entity>.list` or `.get`) bound to a standard GenUI view that renders
  `toDocument` with buttons calling the real actions, and `<app>.seed` for sample records.
  Nothing is seeded unless `seed` is called.
- **Deploy** means: give the app its own database schema with a migration role and a runtime role
  (row-level security, as Kanban and CRM use today, `apps/gateway/src/provision.ts`), put its
  secrets in the cloud's secret store, run the image with the spec, then register it in the
  gateway catalog with a fresh `app_…` id and a `rel_…` release in state `ready`.
- **Only a person can publish**, roll back or delete, and only with the operator role on the admin
  app (publish) or on the published app (rollback, delete). Agents can read status
  (`publish.status`, `publish.list`, `publish.targets`).

## How a publish runs (built)

`publish.deploy(draftId, target)` checks the caller and the spec (`checkDraft` plus the runtime's
own rules: unique action names, no built-in app name, a name the catalog has never used), records a
`deployment` and queues `publish.deployment.advance` in the admin app's outbox. Each event runs
one step and queues the next, so the steps are durable: a crash resumes at the recorded step, and
every step is idempotent against the provider.

```
pending ─▶ provisioning ─▶ deploying ─▶ registering ─▶ live
              database         service       catalog
               secrets                       grants
   any step ──────────────────────────────────────────▶ failed (error + step kept)
```

- The gateway runs outbox work on requests, never on an idle timer (`startDemo`'s drain), so the
  Builder's status polls are what move a publish along; each request advances up to two steps.
- Idempotent per draft and version: the same spec hash returns the same deployment. A failed one,
  or a live one whose service is gone (a restarted local stack), resumes when published again.
  A changed spec becomes the next release, with the same checks as an edit (see "Versions and
  edits"); the previous release is stopped and kept for rollback.
- `registering` writes the catalog entry and gives the publisher's credential the `app-caller` and
  `operator` roles on the new app and its `<name>:*` scope. The draft becomes `deployed`; only this
  code path may set that (hooks refuse it, and any direct write to deployments, otherwise).
- `publish.rollback` starts an earlier release, points the catalog at it and stops (keeps) the
  current one; see "Versions and edits". `publish.delete` needs the app name typed back; it marks the catalog entry `deleted`
  first (so nothing is routed to it), then deletes every release's service, the database and its
  secret. The catalog keeps a deleted app's name for good, so a republish needs a new app id.

## Versions and edits (built)

A published app is changed by editing it, never by publishing over it blind.

- **Where people find it**: **Edit app** beside Go to app on a published app's page, an "Or change
  an app you published" list on the Builder's start screen, and "made in Builder" in the Library.
  Built-in apps (Admin, Kanban, CRM) say they can't be edited. A published app that stopped running
  (the local stack keeps its catalog in memory) is listed under the Library as not running, with
  **Start** (`publish.resume`: provision again, run its live release, register it; records kept).
- **Edit**: **Edit app** calls `publish.edit(deploymentId)`, which returns the app's
  open edit draft or makes one from the **live release's spec** (`appDeploymentId`, `baseReleaseId`
  on the draft). One open edit per app; `restart: true` discards it and starts again from the live
  version. While editing, the app id, name and record name stay fixed (`drafts.save` keeps them,
  hooks refuse direct writes); field `name`s are the stored keys, so renaming means changing a label.
  The Builder shows "Editing <App> · vN" and its button becomes **Publish vN+1**.
- **Change check**: `diffSpecs(base, next)` (`apps/spec-runtime/src/versions.ts`) sorts every change:

  | Class | Changes |
  | --- | --- |
  | Safe | labels, roles, tones, the view (kind, title, group by), buttons (add, remove, change), a new choice value, a new field (empty on existing records), description |
  | Decision | a removed choice value that records use: pick a value **both versions list** to move them to. A removed field: **hide it and keep its data** (default, rollback-safe) or **delete its data** (explicit, irreversible) |
  | Refused | a field's type, the app id / name / record name, losing every title field the live version has, re-adding a kept field's name with another type |

  `publish.plan(draftId)` returns the diff, the decisions and the records each affects, counted on
  the live release (`ComputeProvider.records`, see below), plus `stale` when the live version moved on.
- **Stored records across versions**: a spec app's storage schema is a loose object with every field
  optional, so records written by an older version (before a field existed, or was made a title) read
  and update; title and choice fields are still required when a record is created (a hook), and writes
  can't add undeclared keys. Data a version doesn't declare (a hidden field, or a field a later version
  added, after a rollback) survives its updates.
- **Publishing vN+1**: `publish.deploy` on an edit draft is a compare-and-swap: refused with "the app
  changed since you started editing" unless `baseReleaseId` is still the live release, and refused
  until every decision is answered. Then, in order:

  ```
  pending ─▶ provisioning ─▶ deploying ─▶ migrating ─▶ registering ─▶ live
                              new release   choice remaps  catalog switch,
                              healthy       one transaction  then delete field data,
                                                              then stop the old release
  ```

  `migrating` (only when there are remaps) maps values in one transaction through the new release;
  remap targets are values the old version also lists, so it keeps working meanwhile. Field data is
  deleted only **after** the switch (with the remap re-run for records the old version wrote meanwhile).
  A failure before the switch leaves the old version live and serving; the new release is stopped and
  publishing the same edit again resumes it.
- **History**: each release keeps its spec, who published it, from which draft, when, its change
  summary, its migration and the fields whose data it deleted. The app page's **Versions** list shows
  them with a Live marker and **Roll back** per earlier version (with a confirmation).
- **Rollback**: `publish.rollback(deploymentId, releaseId?)` goes back to **any** earlier version
  (default: the previous one). Refused when a later version deleted data the target shows, or when
  records hold choice values the target doesn't list (counted live), with the reason in the error.
  The current release is stopped and kept, not deleted. Rolling forward is a new edit (vN+1).
- **Record access for publishing**: `ComputeProvider.records(service, { kind: 'stats' | 'migrate' })`
  runs on the release's own database connection: in process for `local`; for servers,
  `POST /embody/records` on the spec runtime, accepting only tokens signed with the gateway's key for
  audience `<app>#records` (app callers' tokens can't be replayed there). It is never one of the
  app's MCP tools.
- **Who**: only people with the operator role on the app may edit, publish a version or roll back;
  agents are refused, and may read `publish.plan` and `publish.status`.

### Per cloud

Every release is its own service (`<app>-<release>`), so the catalog switch is the traffic switch and
a rollback starts a kept, stopped release. Each cloud's own versioning maps onto that:

| | Release | Switch | Rollback | Old release |
| --- | --- | --- | --- | --- |
| **GCP (built)** | one Cloud Run service per release (a service, not a revision, so each has its own URL and env) | catalog `activeRelease` | restart the stopped service, switch the catalog | scaled to zero, labelled `embody-state=stopped`. An alternative is one service per app with a **revision per release** and tagged traffic (`--to-revisions`, `--tag`), which keeps one URL |
| **AWS** | a published **Lambda version** (immutable) of the app's function | an alias (`live`) updated to the new version, plus the catalog | point the alias back at the older version (instant, no cold start beyond the usual) | versions are kept until deleted; nothing to stop |
| **Azure** | a **Container Apps revision** in multiple-revision mode | traffic weight 100% to the new revision (label `live`), plus the catalog | move traffic back to the older revision, reactivating it if needed | deactivated revisions are kept (up to the revision history limit) |

The data steps are the same everywhere: remaps through the new release before the switch, deletes after.

## Image releases (built)

Code apps (Kanban, CRM) are released from **their own container image** instead of a spec, through
the same Publish machinery and the same per-release services. Code: `apps/admin/src/publish/images.ts`
(actions `publish.deployImage`, `activateImage`, `imageStatus`, `deleteImage`; rollback through
`publish.rollbackTo`), the provider's `kind: 'image'` services in `providers/gcp.ts`, the app side in
`apps/gateway/src/standalone.ts` and `app-server.ts`.

- **A release** is: the image by digest (Artifact Registry only, never a tag), plain env, and
  secret *references* (env name → an existing secret, e.g. `DATABASE_URL` →
  `app_kanban0001-database-url`). Publish sets the gateway settings itself (`GATEWAY_JWT_ISSUER`,
  `GATEWAY_JWT_SECRET` = the app's own derived key, `EMBODY_APP_NAME`); a release can't override them.
- **The manifest comes from the running build**: when the service is healthy, Publish reads
  `GET /embody/manifest` from it (Cloud Run ID token, plus a gateway token for audience
  `<app>#manifest` signed with the app's key) and registers exactly that. So the catalog always
  describes the code that runs, and GenUI resource hashes match.
- **Existing apps keep their catalog id**: `appId: app_kanban0001` adopts the catalogued app (its name
  must match), so its credentials and grants keep working. Versions continue the app's release log
  (Kanban's bundled v1–v2 stay as history; their rollback is refused: they shipped in the old
  gateway image).
- **No database step**: an image app keeps its own schema and roles (Kanban's `embody_kanban`).
  Rollback switches services and never migrates or deletes data, so an image app's own migrations
  must be expand-only to roll back across them. Delete removes the catalog entry and every release's
  service, never data or secrets.
- **Staged releases**: `activate: false` stops at `staged`: the new service runs (min 0) next to
  the live one and nothing is routed to it until `publish.activateImage`. This is how the hosted
  demo moved Kanban and CRM out of the gateway with no downtime. `activateImage` on a live app whose
  catalog entry points elsewhere switches back to the live release (roll forward after a gateway
  rollback).
- **The app side**: `startAppServer` runs one code app per process. It accepts only gateway tokens
  for that app (its own key; `authorization` is Cloud Run's IAM header), and runs the app's outbox
  during requests: before each action, and after it before the response ends, for the caller's
  workspace. Cloud Run throttles CPU between requests, so there is no idle worker; events (CRM's
  `sales.opportunity.won` → onboarding handoff) are handled before the caller sees the result.
- **Where**: cloud targets only (the local stack runs code apps in its own process).

## The provider interface

`apps/admin/src/publish/providers/provider.ts`. Compute, database and secrets are separate parts so any
compute can pair with any Postgres (for example Cloud Run with a Neon URL).

```ts
interface DeploymentProvider {
  readonly id: string;                 // 'local', 'gcp', 'aws', 'azure'
  readonly label: string;
  readonly compute: ComputeProvider;
  readonly database: DatabaseProvider;
  readonly secrets: SecretStore;
  check(): Promise<ConnectionCheck>;   // dry run; required to pass before use
}
interface ComputeProvider {            // one service per release, named <appId>-<releaseId>
  run(service: ServiceSpec): Promise<ServiceStatus>;   // create or start; wait until healthy
  stop(name: string): Promise<void>;                   // scale to zero, keep for rollback
  delete(name: string): Promise<void>;                 // gone; deleting a missing one succeeds
  status(name: string): Promise<ServiceStatus>;        // running | stopped | missing, + registration
}
interface ServiceSpec {
  name: string; image: string;                          // image digest of the spec runtime
  env: Record<string, string>;                          // EMBODY_APP_SPEC, EMBODY_APP_VERSION
  secrets: Record<string, SecretRef>;                   // DATABASE_URL → secret
  labels: { 'embody-app': string };
}
interface DatabaseProvider {
  provision(app: { key: string; labels }): Promise<DatabaseInfo>;  // schema + owner + runtime roles + migrations
  drop(key: string): Promise<void>;
}
interface SecretStore {
  put(name, value, labels): Promise<SecretRef>; get(ref): Promise<string | null>; delete(name): Promise<void>;
}
```

`status().registration` is what the gateway registers: endpoint, health check and manifest. In a
cloud it is read from the running service (`GET /manifest` and `/health`) rather than built in
process.

The `local` provider (`apps/admin/src/publish/providers/local.ts`) runs the spec runtime in the gateway's
process: one host per release added through `startDemo().addApp()` and removed with `removeApp()`,
one SQLite file per app under `apps/gateway/.embody/local/apps/`, secrets in memory. A restarted
stack has no published apps running; publishing again restarts them on the same data.

## Google Cloud (built)

- **Setup**: `infra/gcp` (see its README), then `apps/spec-runtime/scripts/release-image.mjs` to
  push the image by digest, then Admin → Settings → Publish targets → Add Google Cloud. A target
  stores ids only (project, region, image digest, runtime service account, the Secret Manager ids
  of the database admin URL and CA, an optional Cloud SQL instance and deployer to act as). Saving
  runs the connection check; publishing needs a passing check for the target's current settings.
- **Credentials**: the metadata server when Admin runs on Cloud Run, otherwise `gcloud auth
  print-access-token`, optionally `--impersonate-service-account` the deployer.
- **Database**: the provider reads the admin URL from Secret Manager and runs
  `provisionAppDatabase` (spec runtime): schema `app_<id>`, NOLOGIN owner and LOGIN runtime roles,
  migrations as the owner, DML-only grants. The runtime URL goes to `embody-<app id>-database-url`.
  With a Cloud SQL instance, services connect over `/cloudsql`.
- **Compute**: one Cloud Run service per release, `e-<app id>-<release id>`, from the image digest,
  as the runtime service account, min 0 / max 2 instances, `DATABASE_URL`, `DATABASE_CA` and
  `GATEWAY_JWT_SECRET` as secret references. `run` returns `starting` until Cloud Run is ready
  and `/health` answers; the publish step stays in `deploying` (at most 15 minutes) and looks
  again on the next request. `stop` labels a release `embody-state=stopped` (Cloud Run already
  scales it to zero); rollback removes the label.
- **Gateway**: published services accept only the workspace gateway's 60-second tokens (the key is
  in `embody-gateway-jwt-<workspace>`). The gateway reaches a service outside its process only
  when its endpoint is in the workspace catalog, and only over HTTPS. The registration's manifest
  is computed by Admin from the same spec runtime version, so the image and Admin must match.
- **Verified live** (2026-12-06, `embody-cloud`, europe-north1, Supabase): `infra/gcp` applied,
  image pushed, connection check passed, Support Tickets and Time off published to Cloud Run,
  used from their views, Chat and MCP, then deleted, leaving no services, app secrets, schemas or
  roles. Two fixes came out of it: the local gateway queues SQLite transactions (a publish step's
  cloud calls run inside one, and overlapping requests were refused), and spec views name tools
  exactly as the gateway's MCP endpoint does (`time-off__time_off_approve`).
- **Not yet**: the gateway calling with Google identity tokens (for organisations that forbid
  `allUsers` invokers), federation from Embody-hosted control planes, and restoring the local
  stack's catalog entries for cloud apps after a restart (the local stack's catalog is in memory).

## Per cloud

One managed Postgres instance per workspace (or per environment), shared by its apps; each app is a
schema with its own roles. Compute scales per app.

| | GCP | AWS | Azure |
| --- | --- | --- | --- |
| **Compute** | Cloud Run service (min instances 0, request-based billing) | Lambda container image + AWS Lambda Web Adapter, Function URL (15 min limit, response streaming) | Container Apps (min replicas 0, HTTP scale rule) |
| **Managed Postgres** | Cloud SQL for PostgreSQL; AlloyDB | RDS for PostgreSQL; Aurora PostgreSQL Serverless v2 | Azure Database for PostgreSQL Flexible Server |
| **Scale to zero (DB)** | Cloud SQL: no; can be stopped by hand (activation policy `NEVER`), storage still billed. AlloyDB: no; smallest primary is always on | RDS: no; a stopped instance restarts by itself after 7 days. Aurora Serverless v2: yes, min 0 ACU with auto-pause; first connection after a pause waits for resume (~15 s) | No serverless tier; Burstable B1ms is the floor; a stopped server restarts by itself after 7 days |
| **External Postgres** | Any URL (Neon and similar scale to zero; Supabase); the URL is stored as a secret and the provider only runs the schema/roles step | same | same |
| **Connections** | Cloud SQL connector or Auth Proxy, or private IP with Direct VPC egress | Lambda in the DB's VPC; RDS Proxy to pool connections (Lambda opens many) | VNet-integrated environment, private access to the server |
| **Image registry** | Artifact Registry | ECR | ACR (Basic is enough) |
| **Secrets** | Secret Manager | Secrets Manager | Key Vault (RBAC mode) |
| **Identity (self-hosted)** | Cloud Run service account / ADC | Lambda or ECS task role | Managed identity |
| **Identity (federated)** | Workload Identity Federation → impersonate the deployer service account | `AssumeRoleWithWebIdentity` into the deployer role | Federated identity credential on a user-assigned identity |

The cheapest fully idle setup is Lambda + Aurora Serverless v2 (both reach zero), or any compute
with an external scale-to-zero Postgres. On GCP and Azure the database is the always-on cost.

## One-time cloud setup: HCL modules

Plain HCL that works with both Terraform and OpenTofu (no provider-specific language features, no
Pulumi). They create only shared, long-lived resources, and **output only ids** (no passwords: the
database admin password goes straight into the cloud's secret store and the output is its id).
Per-app resources are never in Terraform state: the provider creates them by API.

`infra/gcp` (inputs: `project_id`, `region`, `external_database = false`, `federation = null`)
- `google_project_service`: run, sqladmin, artifactregistry, secretmanager, iam, iamcredentials, sts.
- `google_artifact_registry_repository` `embody` (Docker).
- `google_sql_database_instance` (POSTGRES_16, smallest tier, private IP) and an admin user whose
  generated password is written to `google_secret_manager_secret` `embody-db-admin`. Skipped when
  `external_database`.
- `google_service_account` `embody-deployer`: `roles/run.admin`, `roles/iam.serviceAccountUser` on the
  runtime account only, Secret Manager admin limited by an IAM condition to secrets named
  `embody-app-*`, `roles/cloudsql.client`, `roles/artifactregistry.reader`.
- `google_service_account` `embody-app-runtime` (the services' identity): `roles/cloudsql.client`,
  `roles/secretmanager.secretAccessor` conditioned on `embody-app-*`.
- With `federation`: `google_iam_workload_identity_pool` + OIDC provider (Embody's issuer, attribute
  mapping `attribute.workspace = assertion.workspace`) and `roles/iam.workloadIdentityUser` on the
  deployer for `principalSet://…/attribute.workspace/<workspace id>`.
- Outputs: `project_id`, `region`, `registry`, `sql_instance` (connection name), `db_admin_secret`,
  `deployer_service_account`, `runtime_service_account`, `workload_identity_provider`.

`infra/aws` (inputs: `region`, `vpc_id`, `subnet_ids`, `external_database`, `federation`)
- `aws_ecr_repository` `embody/spec-runtime` (immutable tags, scan on push).
- `aws_rds_cluster` aurora-postgresql Serverless v2 (`min_capacity = 0`, auto-pause) with one
  `db.serverless` instance and `manage_master_user_password = true` (Secrets Manager); optional
  `aws_db_proxy`. Security groups: Lambda → proxy/cluster on 5432 only.
- `aws_iam_role` `embody-deployer`: Lambda create/update/delete and Function URL actions, Secrets
  Manager create/delete, all conditioned on the `embody-app` tag (`aws:RequestTag`/`aws:ResourceTag`);
  `iam:PassRole` on the runtime role only; ECR read.
- `aws_iam_role` `embody-app-runtime` for the functions: VPC access, `secretsmanager:GetSecretValue`
  on `embody-app-*`.
- With `federation`: `aws_iam_openid_connect_provider` for Embody's issuer and the deployer role's
  trust policy (`sts:AssumeRoleWithWebIdentity`, `aud` and `sub = workspace:<id>` conditions).
- Outputs: `region`, `ecr_repository_url`, `db_cluster_arn`, `db_endpoint`, `db_admin_secret_arn`,
  `subnet_ids`, `security_group_id`, `deployer_role_arn`, `runtime_role_arn`, `oidc_provider_arn`.

`infra/azure` (inputs: `location`, `resource_group`, `external_database`, `federation`)
- `azurerm_resource_group`, `azurerm_log_analytics_workspace`, `azurerm_container_app_environment`
  (VNet-integrated).
- `azurerm_container_registry` (Basic, admin user off).
- `azurerm_postgresql_flexible_server` (Burstable B1ms, private access) + `azurerm_postgresql_flexible_server_database`;
  admin password in Key Vault.
- `azurerm_key_vault` (RBAC). `azurerm_user_assigned_identity` `embody-deployer`
  (Container Apps Contributor on the resource group, Key Vault Secrets Officer) and `embody-app-runtime`
  (AcrPull, Key Vault Secrets User).
- With `federation`: `azurerm_federated_identity_credential` on the deployer identity (Embody's
  issuer, subject `workspace:<id>`, audience `api://AzureADTokenExchange`).
- Outputs: `subscription_id`, `tenant_id`, `resource_group`, `acr_login_server`, `environment_id`,
  `postgres_server_id`, `postgres_fqdn`, `key_vault_uri`, `deployer_client_id`, `runtime_identity_id`.

The ids go into the target's configuration in the admin app; nothing secret is copied by hand.

## Federation setup

Embody's control plane holds no cloud keys. It signs a short-lived OIDC token (`iss` = Embody's
issuer, `sub` = `workspace:<ws id>`, `aud` per cloud, a few minutes long) and trades it for
short-lived cloud credentials:

- **GCP**: STS token exchange against the workload identity pool provider, then
  `generateAccessToken` for `embody-deployer` (1 h). Setup: the `federation` block of `infra/gcp`.
- **AWS**: `sts:AssumeRoleWithWebIdentity` with the token into `embody-deployer` (session ≤ 1 h).
  Setup: the OIDC provider and trust policy in `infra/aws`.
- **Azure**: client-credentials flow with the token as `client_assertion` for the deployer
  identity's client id, scope `https://management.azure.com/.default` (and Key Vault's).
  Setup: the federated identity credential in `infra/azure`.

Self-hosted (the gateway and admin run in the user's own cloud) skips all of this: the deployer is
the runtime's own identity (ADC on Cloud Run, the task/function role, managed identity).

## Connection check

A target can be chosen in Publish only after its check passed (`publish.check`; the local one is
built). Each step stops the check on failure and says which step and why.

1. **Identity**: get credentials (ambient or federated) and prove who they are (token info,
   `sts:GetCallerIdentity`, token claims).
2. **Setup outputs**: every id from the HCL outputs resolves (registry, database, identities).
3. **Image**: the spec runtime image digest exists in the registry and the runtime identity can pull it.
4. **Secrets**: create `embody-app-check-<rand>` with the `embody-app=check` label, read it back as the
   runtime identity, delete it.
5. **Database**: as the admin, create schema `app_check_<rand>` with owner and runtime roles, run
   the migrations, connect as the runtime role and confirm it is not superuser, cannot bypass RLS
   and owns no tables; drop it all.
6. **Compute dry run**: GCP `services.create` with `validateOnly`; AWS `iam:SimulatePrincipalPolicy`
   for the deployer's actions on a tagged function (Lambda has no dry run); Azure ARM what-if for a
   container app in the environment.
7. **Optional deep check**: run the spec runtime with a one-field spec, call `/health` through the
   gateway, delete it. Proves networking (compute → database) end to end.

## Tagging and cleanup

- Every per-app resource carries `embody-app=<catalog app id>`, plus `embody-workspace=<ws id>`,
  `embody-release=<rel id>` where it applies, and `managed-by=embody`. GCP labels need lower case,
  so the ids are already `[a-z0-9_]`. Names are prefixed: service `<app id>-<release id>`, secret
  `embody-app-<app id>-database-url`, schema `app_<id>` with roles `app_<id>_owner` and
  `app_<id>_runtime` (`COMMENT ON SCHEMA … 'embody-app=<id>'`).
- Delete is ordered: catalog entry `deleted` first, then services, secrets, database.
- A sweeper lists resources by label (Cloud Asset Inventory or per-API label filters; the AWS
  Resource Groups Tagging API; Azure Resource Graph) and removes anything whose app is deleted or
  unknown to the catalog after a grace period. Inactive releases (stopped for rollback) are deleted
  after 30 days (`inactiveReleaseRetentionDays` in the hosted profile).

## Self-hosted and Embody-hosted

- **Self-hosted (first)**: the gateway, admin and published apps run in the user's own GCP project.
  The admin app's deployer is the gateway's own service account. One `infra/gcp` apply, then
  Publish → GCP.
- **Embody-hosted**: Embody runs the gateway and admin; published apps run either in Embody's
  projects (per-workspace project or folder) or in the customer's cloud through federation. The
  provider interface is the same; only how credentials are obtained differs.

## What's left

1. **GCP, remaining**: Workload Identity Federation for Embody-hosted deploys, and a build service so
   Admin's code editing works for hosted apps (today a new image is built with
   `apps/gateway/scripts/release-images.mjs` and released with `deploy-apps.mjs`). Identity-token
   calls from the gateway and Admin on Cloud Run are built (see `apps/gateway/docs/deployment.md`).
2. **AWS adapter**, then **Azure adapter**, with their HCL modules and checks.
3. **Custom-code apps**: apps that are not specs need an isolated build per submission (source
   upload, sandboxed build, image signing, release manifests: embody plan M10–M11) before they can
   use the same providers.
4. Smaller follow-ups: a sweeper for labelled leftovers; restoring published apps when the local
   stack restarts; letting a republish change the app id in place.
