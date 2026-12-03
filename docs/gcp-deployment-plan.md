# GCP deployment plan: Embody Gateway, Kanban, and CRM

Prepared 2026-10-29. The demo is now deployed; see [deployment evidence and connection instructions](../apps/gateway/docs/deployment.md). The phased plan below remains the design reference; it is not a claim that every production milestone was completed.

## Recommendation

Deploy one Cloud Run service in `embody-cloud`, with the gateway, Kanban and CRM
running in one Node.js process/container. Set minimum instances to **0**, maximum
instances initially to **1**, and use **request-based billing**. Retain separate
app plugins, authentication boundaries and isolated schemas while sharing compute.
Use one Supabase Free PostgreSQL project, Artifact Registry, Secret
Manager and built-in logging. First make the applications production-compatible;
the existing local stack cannot simply be published.

Initial scope: one owner/workspace, authenticated CLI and MCP access to both apps,
and their existing GenUI resources. This does not add a standalone browser website.
Cold starts and lower throughput are acceptable to minimize idle cost. Do not add
warm instances, keep-alive requests, a VM, GKE, load balancer, VPC connector, NAT,
read replicas or a permanently running staging environment.

Cloud Run can scale to zero. Supabase Free replaces Cloud SQL's idle cost, subject
to quotas (currently 500 MB database storage and 5 GB egress) and possible pausing
after one week of inactivity. Cloud Run cold starts do not automatically resume a
paused database. Do not add keep-alive traffic to avoid pausing. Supabase Pro
starts at $25/month if these limits are unsuitable. No Cloud SQL is provisioned.

## Verified starting point

- Local gcloud configuration selects `embody-cloud`; the project is active and
  billing is enabled. Read-only inventory returned no Compute Engine instances,
  Cloud Run services, or Cloud SQL instances. Artifact Registry contains a Docker
  repository named `embody-test-m05-images`; inspect its location, ownership and
  cleanup policy before deciding whether to reuse it.
- Kanban runs on 3031; CRM runs on 3033. Each currently owns a SQLite database.
- Both `src/index.ts` entry points explicitly reject `DATABASE_URL`.
- The installed host's `parseAppEnvironment()` requires PostgreSQL in production.
  A Compute Engine VM with SQLite would not resolve this incompatibility.
- The shared gateway in `apps/kanban/scripts/local-gateway.mjs` is development
  infrastructure: loopback listeners, generated credentials, an owner principal,
  and in-memory registration. It is not the production entry point.
- Embody dependencies come from an ignored framework snapshot, pinned to commit
  `1beb29309e45d3cfc9bd2c17525b625513e3de98`. GenUI is not yet published in this setup.
  `.dockerignore` excludes that snapshot although the root overrides require it;
  the current Dockerfiles therefore do not provide a reproducible clean build.
- Existing worktree changes must be preserved and included in a deliberate release
  commit before images are built.
- Baseline `pnpm check` was attempted with Node 24.21.0 and pinned pnpm 10.34.6.
  It fails during the existing Trello typecheck (`embody.config.ts` GenUI binding
  and `src/plugin.ts` action input inferred as `never`), before tests/builds run.
  Resolve that workspace failure or explicitly scope release checks to the three
  deployed components while keeping the root failure visible. Browser tests were
  not run during this planning task.

## Target topology

```text
Codex / other MCP clients / CLI
              | HTTPS + individual Embody credential
              v
   One Cloud Run service / one container / one Node process
   +--------------------------------------------------+
   | gateway: 0.0.0.0:$PORT                            |
   |        | loopback + audience-bound Embody JWT     |
   |        +-> kanban: 127.0.0.1:3031                 |
   |        +-> crm:    127.0.0.1:3033                 |
   +-------------------------+------------------------+
                             | TLS PostgreSQL connection
                             v
                  One Supabase PostgreSQL project
                isolated kanban and crm schemas/roles

Artifact Registry -> pinned image digests
Secret Manager -> service-specific secrets
Cloud Logging/Monitoring -> audit, errors, alerts
```

Only the gateway listens on the Cloud Run ingress port; app hosts bind strictly
to loopback. Allowlist exactly those two loopback origins for gateway dispatch;
retain app-audience JWT verification. Plain HTTP is permitted only inside this
container's loopback boundary; internet traffic uses Cloud Run HTTPS. Verify this
explicit exception against production environment validation rather than using
development mode. The combined process shares one service identity and release
lifecycle; it does not provide isolation against compromise of another component.

Use one runtime service account with access only to required GCP secrets. Connect
to Supabase's IPv4-compatible session pooler over TLS initially, with certificate
and hostname verification. Copy the exact endpoint from the dashboard. No paid
IPv4 add-on, Cloud SQL connector or dedicated VPC infrastructure is needed.
Use custom app runtime roles, not `postgres`, `service_role` or browser API keys.

Use separate app schemas/owners/roles within the project's PostgreSQL database.
Installed framework migrations use unqualified table names: prove a stable,
role-specific `search_path` through pooled connections, with no writable shared
schema in the resolution path. Verify isolation for every infrastructure table.
Do not switch to transaction pooling before verifying schema routing and tenant
transaction state there. Use the installed `pg` adapter, without a Supabase SDK.

Use the generated Cloud Run HTTPS URL initially. Choose a Cloud Run region near
the Supabase region and co-locate Artifact Registry with Cloud Run. Price network
transfer and measure latency across providers; traffic is not automatically free.

## Minimum-resource starting configuration

| Resource | Starting choice |
| --- | --- |
| Cloud Run | One service, one container, min 0 / max 1 at service level; no revision minimums |
| Billing | Request-based; CPU throttled outside requests |
| CPU / memory | Benchmark 0.08 vCPU / 256 MiB; increase to 512 MiB or more CPU only if startup/load tests require it |
| Execution | First generation for fractional CPU; concurrency 1 is required |
| Startup boost | Initially disabled; enable only if measured cold-start cost/latency justifies it |
| PostgreSQL | One Supabase Free project; upgrade only if quotas/availability require it |
| Database storage | Within the 500 MB Free quota initially; isolated app schemas |
| Database connections | Small lazy pools; start with max 1 per app, then measure the total including migration/administration connections |
| Images | One release image in an existing compatible repository; clean up unused images while retaining rollback releases |
| Environments | Production only at rest; temporary local or disposable staging validation |
| Observability | Structured error/audit logs, bounded retention and basic alerts; no synthetic uptime traffic |

These are test candidates, not a claim that three Embody components fit in 256 MiB
or perform adequately on 0.08 vCPU. Choose the smallest configuration that passes
cold-start, representative load and recovery tests; compare total billed runtime
as well as allocated CPU. Supabase Free can pause and is not an always-on
availability commitment. If fractional CPU or concurrency 1 is incompatible
with the actual MCP transport, use 1 vCPU and measured concurrency while keeping
minimum instances at zero and request-based billing.

## Delivery sequence and acceptance gates

### 1. Confirm deployment inputs and capture the baseline

- Confirm project, region, desired monthly budget, owner/workspace identity, and
  whether to import the existing local data or start empty.
- Inventory enabled APIs, quotas, IAM, networking, organization policies and the
  existing image repository. Do not recreate or modify shared resources blindly.
- Capture the intended release commit, framework commit, Node 24, pnpm 10.34.6,
  current `pnpm check` result, and separate browser-test results.
- Price Supabase quotas or paid upgrades, on-demand Cloud Run usage,
  backups, cross-provider transfer, logs and image builds. Record an idle monthly floor separately
  from estimated active usage, and configure budget alerts. Record a monthly estimate
  using current prices; alerts do not enforce a spending cap.

**Exit:** deployment inputs and a costed resource inventory are recorded.

### 2. Prove PostgreSQL compatibility before removing app guards

- Add disposable PostgreSQL integration tests using `@embody/testing` and verified
  installed storage APIs. Keep the existing SQLite local workflow working.
- Test Kanban graph mutations under conflicting concurrent requests: blockers,
  hierarchy cycles, project boundaries, deletes and all-or-nothing updates.
- Test CRM relationship references, stage policies, stale revisions, activity
  sequencing and concurrent company/contact/lead updates.
- Establish database transaction serialization/locking and retry behavior where
  required. A process-local mutex or Cloud Run maximum of one instance is not a
  database correctness guarantee, especially during overlapping revisions.
- Exercise two organizations with a non-owner, non-superuser runtime role without
  `BYPASSRLS`; verify entities and outbox cannot cross organization boundaries.
- Separate schema migration credentials from runtime credentials. The host boots
  its storage through the kernel: verify schema initialization works with runtime
  permissions after migrations, or use a supported pre-migrated storage adapter.
- Only after these pass, replace the unconditional PostgreSQL rejections with
  validated production configuration and retain explicit environment validation.

**Exit:** both apps run with `NODE_ENV=production` against PostgreSQL and preserve
their business invariants under concurrent access.

### 3. Build a production gateway with durable identity and catalog

- Scaffold a private ESM TypeScript `apps/gateway` package using the repository's
  Embody scaffold convention; verify the scaffold against installed declarations.
  Put gateway/auth dependencies in this package rather than the root.
- For this single-workspace deployment, use installed `createGateway`,
  `GatewayRegistry`, `AuthChain` and `apiKeyProvider`. Reconstruct the catalog from
  trusted bundled app manifests at every boot, using the verified registry API;
  do not add a gateway database just for two fixed app registrations.
- Provision expiring, individually scoped credentials outside the container and
  load stable identity records from Secret Manager. Never generate client or
  signing credentials on cold start. Rotate/revoke through a versioned secret and
  replacement revision; retire old revisions so revoked credentials cannot remain
  active. Preserve root `/mcp`, `/mcp/kanban` and `/mcp/crm` client routes.
- Use supported lower-level production host assembly without automatic remote
  registration, heartbeat or health polling. Boot both app hosts and seed the
  local catalog before advertising readiness. The catalog must not expire merely
  because CPU was suspended during idle time; verify TTL and health semantics in
  the installed framework. Do not add a timer to keep registrations alive.
- Restrict catalog endpoint origins to the two fixed loopback app origins.
  Add audience-bound, short-lived signing, limits, structured audit export, and
  controlled credential/signing-key rotation. Keep plaintext credentials out of logs.
- Verify gateway dispatch and GenUI resource fetches reach only the authenticated
  loopback hosts. Preserve Embody's `X-Gateway-Auth`; separate Cloud Run app
  services and Google service-to-service tokens are unnecessary in this topology.
- Test restart recovery, credential expiry/revocation, cross-workspace isolation,
  app-scoped discovery and negotiated GenUI resources. Establish MCP session and
  reconnect behavior before allowing multiple gateway instances.

### 3a. Make execution safe when idle compute disappears

- Inventory outbox, event-delivery and workflow workers in both applications.
  Finish required synchronous work before responding. Never rely on a timer,
  in-memory queue or worker continuing after the HTTP response.
- If no delayed/durable work is used, do not provision a worker or queue. Use
  supported host assembly to avoid unnecessary continuous polling loops.
- If a feature requires delayed work or retries, persist its intent transactionally
  and add only the needed Cloud Tasks queue plus IAM-protected request handler.
  Ensure pending work is reliably enqueued despite a crash between commit and
  task creation: use a tested recovery drain, adding a minimal Scheduler trigger
  only if necessary. Do not promise guaranteed asynchronous delivery from a
  best-effort post-response enqueue. Dedupe retries and bound each drain request.
- Remove registration heartbeats, warmers, scheduled pings and external health
  polling. Prefer passive error/latency alerts. Any required scheduled work should
  wake the service only for actual work, then finish and allow it to become idle.
- Use short-lived, request-bound MCP responses where the installed transport
  supports them. Close idle SSE/streaming connections instead of keeping requests
  open indefinitely. Clients must reconnect/reinitialize after shutdown; no
  session correctness may depend solely on process memory. With concurrency 1,
  prove an idle stream cannot block tool calls; otherwise use the configuration
  fallback above. Preserve negotiated GenUI compatibility.
- Explicitly test boot from zero, a first tool call after idle, resource retrieval,
  durable state survival and full return to zero after clients disconnect. Idle
  MCP clients that keep streams open can prevent scale-to-zero; document required
  client behavior. Scaling to zero is platform-managed, not immediate on response.

**Exit:** every required operation either completes within a request or has a
tested durable wake-up path; no periodic process is needed just to stay alive.

**Exit:** a production-mode local/container deployment passes authenticated CLI,
MCP, GenUI, persistence and denial tests using disposable PostgreSQL databases.

### 4. Produce reproducible images and infrastructure

- Make framework preparation reproducible in CI from the exact reviewed source
  commit before frozen-lockfile installation. Supply it through a dedicated build
  stage/context; do not broadly include ignored `.embody` directories with data.
- Build Linux images on Cloud Build or compatible CI with Node 24 and the single
  root lockfile. Include shared workspace packages and compiled GenUI assets.
  Use non-root runtime images and build once, rather than compiling on startup.
- Add one production image and launcher that imports both apps and the gateway.
  Bind only the gateway to `0.0.0.0:$PORT`; bind app hosts to loopback. Shut down
  all runtimes together on SIGTERM. Test native dependencies in the chosen
  execution environment and fail the whole startup if either app cannot boot.
- Define reviewed Terraform under `infra/gcp/`: required APIs, Artifact Registry,
  one runtime identity/IAM, secrets, one Cloud Run service and alerts. Document
  Supabase role/schema provisioning separately; do not provision Cloud SQL.
  Protect Terraform state and avoid putting plaintext secrets in source or state.
- Use separate Kanban/CRM schemas and runtime roles in Supabase. Disable the Data
  API for a dedicated database-only project. For an existing shared project, keep
  these schemas unexposed and revoke API-role grants without affecting other apps.
- Do not assume Free includes managed recoverable backups. Create encrypted
  logical backups in a restricted bucket with short retention and a restore drill.
  A daily recovery target requires a daily backup job/trigger; it need not invoke
  or keep the app warm. Capture both app schemas consistently.
- Run schema migrations as a one-off CI/release step with migration-only
  credentials. Do not create a permanently running migration service.
- Enforce min 0 / max 1 and request-based billing in Terraform, including revision
  settings. Do not introduce warm instances as a workaround for worker correctness.
  Database correctness must still tolerate overlapping revisions and retries.
- Use attached identities and workload identity federation for CI, rather than
  downloaded service-account keys. Pin deployed images and secret versions.

**Exit:** a clean checkout produces tested images and a reviewable infrastructure
plan with no live secrets or local databases in build artifacts.

### 5. Deploy staging, rehearse recovery, then cut over

1. Validate locally with disposable PostgreSQL and synthetic data. For cloud-only
   checks, create a temporary Cloud Run service and isolated Supabase test
   schemas/credentials where practical; remove these after verification.
2. Run migrations and deploy the combined image with narrowly scoped test
   credentials. Verify catalog/readiness is reconstructed without heartbeats.
3. Test missing/expired credentials, wrong app audience, unauthorized tools,
   cross-organization access and attempts to reach app ports externally. Inspectors
   must be absent.
4. Through deployed CLI/MCP, create/read/update Kanban tasks and CRM records,
   render both GenUI resources in an Apps-capable client, and verify persistence.
5. Restart/redeploy the combined service, exercise conflicting writes and
   interrupted streams, rotate a credential, and restore into an isolated target.
   Observe all Cloud Run instances reach zero after idle; then verify a real MCP
   call cold-starts the stack and returns the expected persisted data. Record
   latency, peak memory and billed runtime at each candidate resource size.
6. If importing local data: stop writers, take verified SQLite backups, run an
   idempotent migration preserving IDs, references and timestamps, and map local
   organization IDs to the production workspace. Compare counts and representative
   graphs/relationships. Rehearse before the production maintenance window.
7. Deploy the same tested image digest to production, run the release/provisioning
   job, verify health and catalog readiness, then switch client configuration to
   the production HTTPS gateway URL using the client's secret facility. Remove
   temporary cloud validation resources and obsolete tagged revisions.

**Exit:** deployed acceptance evidence and a successful restore drill are recorded.

## Operations and rollback

- Log request IDs, app/workspace identity and action outcomes without recording
  secrets or unnecessary CRM payloads. Alert on errors/latency, unavailable hosts,
  database saturation, backup failures and unusual authorization failures.
- Initial targets to confirm: RPO <= 24 hours, RTO <= 4 hours. Measure both through
  the restore drill. The RPO requires scheduled backups; the RTO is not an uptime
  guarantee on Free. Test paused databases, quota exhaustion and stale connections.
- Keep the previous tested image digest and backward-compatible schema available.
  Roll back the single image with its matching bundled app manifests/resources
  and compatible secret versions. Verify supported clients reconnect.
- Prefer expand/contract migrations. An image rollback does not undo a destructive
  schema migration; database restore requires a deliberate recovery window and
  accounting for writes since the recovery point.
- Preserve local source databases after import. If production has accepted writes,
  switching clients back to SQLite requires reconciliation, not just a URL change.
- Record operating commands, owners, credential rotation, backup retention and
  recovery steps in a production runbook.

## Planning estimate

Re-estimate the original 5–10 engineering-day allowance after the PostgreSQL and
request-bound worker/MCP investigations. Consolidation reduces infrastructure but
does not remove those compatibility tasks. No spending estimate is asserted until
the smallest passing configuration is benchmarked and current regional prices are
checked. Initial light-use estimate is $0–3/month with unused free allowances,
excluding additional backup/build/transfer costs. This is not a spending cap.
Supabase Pro starts at $25/month before GCP usage.

## Compatibility, access and owner inputs

MCP and CLI continue to use the Embody gateway; changing the database provider
must not change the domain actions or expose database credentials to clients.
CLI uses `EMBODY_GATEWAY_URL` and `EMBODY_TOKEN`. MCP uses `/mcp`, `/mcp/kanban`
or `/mcp/crm` with its own credential; GenUI resources remain gateway-mediated.
Full parity is a deployment acceptance target, not yet verified. Test every
published action, generated CRUD boundary, denial policy and GenUI resource,
including the first call after idle and supported-client reconnection. If a
client requires OAuth rather than a configured token/CLI bridge, implement and
verify that separately; Supabase Auth does not automatically supply MCP OAuth.

Access design:

- The HTTPS gateway is reachable without Google IAM login for ordinary MCP/CLI
  compatibility. Authenticate catalog, action, tool and resource routes with
  Embody credentials; only minimal health information may be unauthenticated.
- Give the human owner, each CLI integration and each agent/MCP client separate
  expiring tokens mapped to organization, actor, roles and explicit action scopes.
  Default agent access excludes destructive operations. App-scoped URLs do not
  replace scope checks. Verify CRM projections require authority over all data
  they aggregate, rather than assuming generic read-only access is sufficient.
- Retain business invariants in server hooks/actions and tenant isolation in
  PostgreSQL RLS. Separate schema owners/migration users from runtime roles;
  runtime roles must neither own tables nor bypass RLS. Verify cross-app schema
  denial on pooled connections, including infrastructure tables.
- Keep database passwords/signing material in Secret Manager and client tokens
  in client secret storage. Version and rotate credentials, deploy replacements
  and retire old revisions to revoke cached credentials. Record audit identities.
- Supabase Auth is unnecessary for the initial token-based clients. Disable the
  Data API for a dedicated database-only project, keeping database access behind
  the application. Do not grant browser/API roles access to the Embody schemas.

Needed from the owner:

1. Create/select a Supabase project; provide its dashboard URL/project reference,
   region and non-secret session-pooler connection details.
2. Supply database administration credentials through an ignored local credential
   file or secret store; provide only its path/identifier in chat. We will create
   restricted app roles. No broad Supabase account token is needed for this
   database-only setup; do not paste passwords or tokens into the conversation.
3. Choose import of current local Kanban/CRM data versus an empty database, and
   identify additional people/agents needing access. Default is one human owner
   plus a separate restricted Codex credential; GCP remains `embody-cloud`.

Continue local compatibility/build preparation while inputs are pending. Do not
modify an existing Supabase project until its intended use and credentials are
established.

## Evidence and platform references

Local evidence: app entry points/configs, shared gateway scripts, Dockerfiles,
`.dockerignore`, `scripts/prepare-local-embody.mjs`, root overrides, installed
`@embody/host`, `@embody/storage`, and `@embody/gateway` source/declarations, and
read-only gcloud inventory on 2026-10-29. This plan is not deployment verification.

- [Cloud Run runtime contract](https://docs.cloud.google.com/run/docs/container-contract): ephemeral filesystems, listener and shutdown requirements.
- [Cloud Run billing and background execution](https://docs.cloud.google.com/run/docs/configuring/billing-settings): CPU allocation and warm-instance behavior.
- [Cloud Run minimum instances](https://docs.cloud.google.com/run/docs/configuring/min-instances): zero minimums and revision-level settings.
- [Cloud Run CPU limits](https://docs.cloud.google.com/run/docs/configuring/services/cpu): fractional CPU requires first-generation execution, request-based billing and concurrency 1.
- [Cloud Run development tips](https://docs.cloud.google.com/run/docs/tips/general): avoid post-response background work with request-based billing.

- [Supabase pricing](https://supabase.com/pricing): Free quotas, inactivity pausing and Pro pricing.
- [Supabase PostgreSQL connections](https://supabase.com/docs/guides/database/connecting-to-postgres): pooler modes, IPv4, TLS and custom-role connection names.
- [Supabase API security](https://supabase.com/docs/guides/api/securing-your-api): disable the Data API for database-only projects.
