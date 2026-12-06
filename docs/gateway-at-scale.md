# One gateway for thousands of apps

Status: **approved and built** (2026-12-06), except where "Built, and what is left" says otherwise.

The workspace gateway should track and manage every app in a workspace, however it got there, and
keep doing so with thousands of apps. Today it doesn't:

- Only apps published from Admin's Builder have versions, and that history lives in **Admin's own
  database** (`deployment.releases`), not in the gateway.
- Kanban, CRM and Admin are bundled into the gateway image and all share one fixed release id,
  `DEMO_RELEASE = rel_demo000001` (`apps/gateway/src/platform.ts`).
- The framework's `embody` CLI has **no deploy command** (`.embody/framework/cli/dist/index.js`:
  only `apps list|inspect`, action calls, `dev` and the `mcp` bridge). There is no "deployed by the
  CLI" path to track yet; this design adds one.
- The framework's workspace gateway (`createWorkspaceGateway`, read-only snapshot) authenticates and
  then calls `store.snapshot(workspaceId)` on **every request**. `PostgresGatewayStore.snapshot` is
  one `jsonb_agg` of every app document, manifests included. At 3,000 apps with 20 KB manifests that
  is ~60 MB read and parsed per request.

The framework is a read-only snapshot here, so everything below is built in this repository on top
of the declared interfaces (`GatewayStore`, `createWorkspaceGateway`, the gateway's Fastify instance,
`@embody/host`). Where the right fix belongs in the framework, it is listed under "Framework asks".

## Words

- **App**: one catalog entry (`app_…` id, unique name like `bookings`). It owns its data.
- **Release**: an immutable, numbered version of an app: what code ran (artifact digests), its
  manifest, its entity-schema hash, the migrations that took the data to it, where it came from
  (`source`), who made it, when, and what changed. Release ids never repeat; `version` is
  1, 2, 3… per app. A release is never edited, only its **state** moves
  (`deploying → live → kept | failed | retired`).
- **Revision**: an infrastructure instance of a release: a Cloud Run revision, a Lambda version, a
  Container Apps revision, a local host process. A release can have several revisions over time (a
  restart after the local stack stops, a Cloud Run redeploy of the same digest after a config fix);
  they all run the same artifact. Revisions are recorded on the release, not as new releases.
- **Catalog revision**: the CAS counter on the catalog entry (`CatalogApp.revision`). Unrelated to
  the two above; it guards the active-release pointer.
- **Active release**: `CatalogApp.activeRelease`. Switching it is the deploy and the rollback.

## 3. Versions and revisions: one release log for every source

### What the gateway stores

A new platform table next to the framework's three (`embody_release_log`, deliberately not
`embody_platform_*` so gateway images from before it, which count exactly three such tables at boot, keep starting; owned by
`embody_platform_owner`, DML for the runtime role), and the same shape in memory for the local
stack. It is append-only except for `state` and `revisions` updates, which are CAS on the row's
own `revision`.

```
release {
  workspaceId, appId, releaseId (rel_…), version (1,2,3… per app), revision (CAS)
  source: 'admin' | 'cli' | 'bundled' | 'hosted'
  artifact: { kind: 'spec' | 'image' | 'bundle' | 'endpoint', digest: 'sha256:…',
              runtime?: { image: 'sha256:…' }, uri?: 'blob://sha256/…' }
  manifestHash, schemaHash          // sha256 of the manifest / of the entity schemas
  registration                      // endpoint, health check, manifest (the catalog copy)
  runner: { provider: 'local' | 'gcp' | 'external' | 'gateway-image', service?: string } | null
  migrations: { remap[], clear[], deleted[], irreversible: boolean }
  changes: string[]                 // summary people read
  baseReleaseId?, createdBy (actor id), createdAt, liveAt?
  state: 'deploying' | 'live' | 'kept' | 'failed' | 'retired'
  revisions: [{ id, at, note }]     // infrastructure instances, newest last, capped
}
```

`(workspaceId, appId, version)` is unique; listing is keyset-paginated on `(appId, version DESC)`.

### Who writes it: every registration path

All paths call one function in `apps/gateway/src/releases.ts`:
`recordRelease(stores, { app, release, activate })`. It appends the release, then (if `activate`)
moves `CatalogApp.activeRelease` with `putApp(…, expectedRevision)` and marks the previous live
release `kept`. If the pointer CAS loses, the new release stays `kept` and the caller gets a 409.

| Source | When | Artifact | Runner | Release id |
| --- | --- | --- | --- | --- |
| `bundled` | gateway boot (`syncCatalog`) | `bundle`: sha256 of the app's built `dist/` tree plus the gateway image digest when known | `gateway-image` | a **new** release only when the digest changed; otherwise the boot is a new revision of the same release |
| `hosted` | `deploy.mjs` after a Cloud Run deploy | the gateway image digest | `gateway-image` | one per bundled app whose digest changed, recorded on that revision's first boot |
| `admin` | Builder publish `registering` step, rollback, resume | `spec` (digest of the spec, kept in the blob store) + spec-runtime image digest | `local` or `gcp` with the service name | Admin's existing `rel_…` id, so history lines up |
| `cli` | `embody-deploy` (new, below) | `spec` + runtime image, or `endpoint` for a self-hosted app | `local`, `gcp` or `external` | new |

### The CLI path (new)

There is no `embody deploy` in the framework, so the repo gets one: a `deploy` command in a new
workspace package `packages/deploy-cli` (bin `embody-deploy`; upstream ask: fold it into
`@embody/cli`). It talks only to the gateway's new release API with an operator credential
(`EMBODY_GATEWAY_URL`, `EMBODY_TOKEN`, as `@embody/cli` does):

```
embody-deploy spec ./bookings.spec.json [--target local|gcp]   # spec app: the gateway runs it
embody-deploy register --endpoint https://… [--app name]        # self-hosted app: the gateway routes to it
embody-deploy releases <app>                                    # history
embody-deploy rollback <app> [--to v3]
```

`embody-deploy spec` runs through the workspace's control plane, which is Admin's publish
pipeline: it calls Admin's actions through the gateway (`publish.deploySpec` with
`source: 'cli'`, then `publish.status`), exactly as `@embody/cli` calls any app's actions. So CLI
and Builder apps share one step machine, one set of providers (local, gcp) and one set of data
checks, and differ only in `source` and in having no Builder draft to edit (Admin offers
"Edit in Builder" to import one). Considered instead: moving the providers into a shared package
the gateway runs itself; rejected for now as a second copy of the step machine. Custom-code apps (arbitrary `embody.config.ts`) need a sandboxed build
before a gateway may run them; until then the CLI registers their **endpoint** and the gateway
tracks releases it cannot run (see Rollback).

### Moving Admin's history into the gateway

The gateway becomes the one source of truth for *releases*; Admin keeps only its *workflow* state.

1. Admin gets the release store through its existing `Platform` handle (`platform.releases`,
   next to `platform.store`), in process, as it gets the catalog today.
2. At each point where Admin now pushes onto `deployment.releases` and calls `putApp`, it calls
   `recordRelease` instead (same ids, same versions). The spec goes to the blob store by digest.
3. `deployment.releases` stays as a **mirror** for one version (read by nothing new), then becomes
   a list of release ids. A boot-time backfill copies existing Admin releases into the log
   (idempotent on `releaseId`).
4. Admin's Versions list reads the gateway log for **every** app.

### Replacing `DEMO_RELEASE`

`syncCatalog` stops writing `rel_demo000001`. On boot it computes each bundled app's digest and
records a `bundled` release when the digest is new, so Kanban, CRM and Admin each get their own
v1, v2… The existing `rel_demo000001` catalog value is backfilled as each app's v1
(`source: 'bundled'`, `artifact.digest: 'unknown'`, `changes: ['Before release tracking']`).

## 4. Rollback

A rollback is a CAS flip of `activeRelease` to a **kept** release, after the runner has started
that release's service and it is healthy. The current release becomes `kept`. Nothing is
deleted.

**When it is offered** (`rollbackBlocked` computed by the gateway, shown in Admin; null = offered):

| Release | Offered when | Otherwise, the reason shown |
| --- | --- | --- |
| `admin` / `cli` spec on `local`/`gcp` | the runner can start the service again, and the data checks pass | "Its service was deleted", or the data reason |
| `cli` endpoint (`external`) | that endpoint still answers `/health` with the release's manifest hash | "The gateway doesn't run this app. Redeploy v3 with embody-deploy, then roll back." |
| `bundled` / `hosted` | never from Admin | "Kanban ships inside the gateway image. Roll back the gateway (deploy.mjs prints the command)." |
| any | — | "Later version v5 deleted data v3 shows" (irreversible marker) / "4 records hold Status 'cancelled', which v3 doesn't list" (live count) / "It failed and never ran" |

**Data compatibility rules** (generalising what spec apps already do):

- Migrations are **expand/contract**. Expand steps (add field, add choice value, remap into values
  both versions list) keep the previous release working, so rolling back over them is safe.
- Contract steps (delete a field's data, drop a column) run only **after** the switch, are marked
  `irreversible`, and block rollback to any release that reads what they removed.
- Before a rollback the gateway asks the running release for live checks
  (`ComputeProvider.records`, `POST /embody/records` today for spec apps): choice values in use
  that the target doesn't list.
- Releases with a different `schemaHash` and no recorded migration path are treated as
  irreversible both ways (custom-code apps until they declare migrations).

**Kept releases cost nothing idle**: Cloud Run min-instances 0 and an `embody-state=kept` label;
AWS Lambda versions are free until invoked; Azure inactive revisions are free. Local releases
are not running (no process) and start on rollback.

**Retention**: keep the live release, the last 10 kept releases and everything newer than 30 days
(`HOSTED_PROFILE.inactiveReleaseRetentionDays`); older ones become `retired`: their service is
deleted, the log row stays forever (it is small), and rollback says "retired on <date>".

**Rolling forward** after a rollback is a new release (vN+1), never re-activating a newer one,
so the log stays a straight line.

## 1. Connections to thousands of apps and databases

### Gateway to apps

**Catalog lookup without loading the whole catalog per request.** Options considered:
(a) change the framework to look up one app per request: right, but read-only here;
(b) a TTL cache: stale for up to the TTL after a disable/rollback;
(c) **chosen**: a `CachedGatewayStore` wrapper that keeps each workspace's snapshot in memory and
revalidates with a one-row probe. Every catalog or credential write bumps
`embody_platform_workspaces.revision` in the same transaction (verified in `store.js`), so
`SELECT revision FROM embody_platform_workspaces WHERE id = $1` (primary key, sub-millisecond)
says whether the cached snapshot is current. On a change it reloads **only changed rows**
(`SELECT id, document->'revision'` then the changed documents), not the `jsonb_agg` of everything.
Writes through the wrapper update the cache directly. Credentials are looked up by hash, as now
(indexed). Cost: memory, ~manifest size × apps per workspace per gateway instance (3,000 × 20 KB ≈
60 MB), so a hosted gateway serving that workspace needs 512 MiB–1 GiB, not today's 256 MiB.
Beyond ~10,000 apps per workspace, shard: route `/w/<ws>` to a gateway instance group per workspace
(Cloud Run service per workspace cell).

The framework then filters and maps the cached array per request (in memory; measured below) and
finds the target with `apps.find` (linear, microseconds at 5,000).

**HTTP to apps.** Node's `fetch` (undici) keeps a keep-alive pool per origin; one origin per app
release. Add to `loopbackFetch` (the gateway's injected `fetch`, the one place every call goes
through): a per-origin **timeout** (30 s actions, matching `actionDeadlineSeconds`; 10 s resources),
a **circuit breaker** per app (open after 5 consecutive failures or timeouts, half-open after 30 s,
the app shows `unavailable` in Admin while open), and an idle-pool cap (`connections: 16` per
origin, idle sockets closed after 30 s) so 3,000 rarely used apps hold no sockets.
**Health checks** are lazy, never a poller over thousands of apps: the breaker records failures, and
Admin's app page asks `/health` on demand. Scale-to-zero apps (Cloud Run min 0) hold no
connections; the first call pays the cold start (timeout covers it).
**Rate limits**: today one `FixedWindowRateLimiter(120/min)` per principal. Add a per-app limit in
`loopbackFetch` (default 600/min per app per gateway instance) so one hot app can't starve the
gateway; hosted, Cloud Armor or API Gateway quotas sit in front.

**GCP (built target)**: Cloud Run → Cloud Run over HTTPS with service URLs; optional
Serverless VPC / Direct VPC egress for private ingress. **AWS**: Lambda Function URLs, or an ALB
with one target group per app; API Gateway usage plans for limits. **Azure**: Container Apps
internal ingress inside one environment; APIM for limits.

### Apps to databases

**Schema per app (chosen) versus database per app.** Schema per app in one Postgres per
workspace (or per cell of apps) is what spec apps and Kanban/CRM do: `app_<id>` schema, a NOLOGIN
owner, a LOGIN runtime role with DML only. Database per app isolates better (backups, noisy
neighbours) but a managed instance per app costs ~$10–50/month each on Cloud SQL/RDS/Azure, so it is
for paying, large apps only (the provider interface already allows any Postgres URL per app, e.g.
Neon databases that scale to zero).

**The real limit is connections**: Postgres handles a few hundred backends, and thousands of apps
× instances × pool size won't fit. Rules:

- Every app runtime role gets `ALTER ROLE … CONNECTION LIMIT 5` (= `databaseConnectionsPerInstance`)
  and app pools use `max: 2`, `idleTimeoutMillis: 10s`, so idle and scaled-to-zero apps hold none.
- Apps connect through a pooler: Supabase's Supavisor (built: session mode, because roles rely on
  `search_path` and `serializable` session settings; transaction mode needs those passed per
  transaction with `SET LOCAL`, which `@embody/storage` would have to do — a framework ask),
  PgBouncer on GCE/GKE or the **Cloud SQL connector / Auth Proxy** (GCP), **RDS Proxy** (AWS),
  Azure's **built-in PgBouncer** on Flexible Server.
- Capacity planning: one pooler + Postgres cell carries ~500–1,000 apps with a few hundred active at
  once. Past that, new apps go to a new cell (the provider records the cell in the release's
  runner), never moving existing apps.

**The gateway's own store**: two pools: the platform runtime role (`max: 4`) for the catalog,
credentials and release log, and nothing else; the cache above means it serves requests with one
probe query each.

### MCP for an agent

An agent can't take 30,000 tools. The framework's MCP handler returns every granted tool on
`tools/list` without pagination, and offers per-app endpoints (`/w/<ws>/mcp/<app>`). Plan:

1. **Grants bound the list** (today): the workspace `/mcp` lists only apps the credential may
   call. Agent credentials are issued per app or per small set of apps, as they are now.
2. **A directory, lazily loaded** (build): Admin gains read-only `catalog.search({ q, cursor,
   limit })` and `catalog.describe({ app })`, so a workspace-wide agent finds an app by words and
   then calls it, or connects to that app's `/mcp/<app>` endpoint.
3. **A cap on the workspace endpoint** (build): when a credential can call more than 50 apps, the
   gateway answers workspace `tools/list` with the directory tools plus the apps the credential is
   pinned to (`metadata.pinnedApps`), and says so in the tool descriptions. Per-app endpoints are
   unchanged.
4. Framework ask: honour MCP's `cursor` on `tools/list` and add `notifications/tools/list_changed`.

## 2. Storing app code and files

- **Artifacts are immutable and content-addressed.** A blob store keyed by `sha256:<hex>`:
  specs (JSON), source bundles (tar.zst of a built app), release manifests. Images are referenced by
  registry digest only (Artifact Registry / ECR / ACR, immutable tags), never copied. Local:
  `apps/gateway/.embody/local/blobs/sha256/ab/<hex>` (ignored). GCP: a GCS bucket
  `embody-artifacts-<project>` with uniform access, object versioning off (content-addressed
  names never change), retention policy for the minimum keep window. AWS: S3 with Object Lock
  optional. Azure: Blob Storage container. The release row stores the digest, not the bytes.
- **Files users upload to apps** never go in the gateway database or the app's rows: object
  storage under `apps/<appId>/` with short-lived signed upload/download URLs (GCS V4 signed URLs,
  S3 presigned, Azure SAS) issued by the app's host; rows keep the object key and digest. Deleting
  an app deletes its prefix after its data retention. Not needed by today's apps; this is the rule
  for when one does.
- **Garbage collection**: a daily sweep (Cloud Scheduler → a gateway maintenance route, or run on
  boot locally) marks blobs referenced by any non-retired release, and deletes unreferenced blobs
  older than 7 days (`sourceRetentionDays`). Image digests of retired releases are untagged for the
  registry's own cleanup policy. Services of retired releases and leftovers labelled
  `embody-app=<id>` with no release are deleted by the same sweep.

## Kanban and CRM: stay bundled (for now)

Considered: make each its own Cloud Run service with its own image (true per-app releases and
rollbacks). Chosen: **keep them in the gateway image**, with real per-app release tracking. Why:
they hold GenUI resources, workflows-free outbox draining that the gateway runs per request, fixed
loopback ports and their own Postgres schemas wired into the gateway's secret; splitting them is a
service per app (two extra always-cold services on the demo's free-tier budget) and an image
pipeline per app, which is exactly the custom-code build path (M10–M11) not yet built. Their
releases are tracked (`bundled`/`hosted`), their rollback is the gateway's own Cloud Run revision
rollback, and Admin says so. They move out once custom-code builds exist, through the CLI path.

## Admin's own versioning

Admin is a bundled app too: its releases are `bundled` (local) or `hosted`, by digest, shown in
its own Versions list read-only, rolled back with the gateway image. Admin's database migrations
are expand-only (new entity fields optional), so an older Admin image can run on a newer schema.

## Pagination and search

- **Gateway release API** (new, in `apps/gateway`, on the gateway's Fastify instance, behind the
  same credential check): `GET /w/<ws>/api/apps?q=&cursor=&limit=` (keyset on name, `q` matches
  name/title, max 100), `GET /w/<ws>/api/apps/<app>/releases?cursor=&limit=` (keyset on version
  desc), `POST …/releases` (CLI), `POST …/rollback`. Cursors are opaque base64 of the last key.
- **Admin actions**: `catalog.list({ q, cursor, limit, source, state })` returns a page and
  `nextCursor`; `releases.list({ appId, cursor })`; the Library pages 50 at a time with a search
  box and "Load more"; the Versions list pages 20 at a time.
- Framework `GET /api/catalog` (used by `@embody/cli`) stays unpaginated; at scale the CLI should
  move to the paginated route (framework ask).

## Security model

Goal: **only people and agents given access through Embody reach an app or its data**, every
layer checks that on its own (no layer trusts the one in front), and apps meet a fixed baseline
before a release may go live.

### Gaps found in today's build

1. **One shared signing key for every app.** The framework's `issueGatewayToken` always signs
   HS256 with the gateway's single key, and every published app gets that key
   (`GATEWAY_JWT_SECRET`) to verify. Any one app, if compromised, can mint tokens for every other
   app and for `<app>#records`.
2. **Cloud Run apps are on the public internet** (`allUsers` invoker, `INGRESS_TRAFFIC_ALL`).
   They refuse requests without a gateway token, but anyone can reach and probe them.
3. **Long-lived bearer tokens** (up to 365 days) are the only sign-in; no single sign-on, no MFA.
4. The local stack writes an owner token to `admin/web/.env.local` (local development only).

### Layer 1: who gets in (the gateway)

- Every request carries a workspace credential; the gateway re-reads it (hash lookup) on every
  request: expired, revoked or other-workspace credentials are refused. The catalog cache keeps
  this: revoking bumps the workspace revision in the same transaction, so the very next request
  sees it (tested).
- An app is visible and callable only with a grant on **that app** (`app:call`), and each action
  only with a matching scope. Agents get per-app, read-mostly grants; destructive and control-plane
  actions (publish, rollback, issue tokens) require a person (`requireHuman`), as today.
- **People sign in with the workspace's identity provider** (build for hosted Admin): Google
  Workspace / Entra ID / Okta over OIDC, MFA enforced by the IdP. Sign-in exchanges the IdP token
  for a **short-lived** workspace credential (8 h people, 30 days max agents, 365-day option
  removed). Removing someone in the IdP ends access at their next sign-in; revocation in Admin is
  immediate.
- Tokens are shown once, stored only as hashes, never logged, and kept out of URLs.
- Rate limits per credential and per app; every call is audited with the credential id, app,
  action and outcome (`jsonLineAuditSink` → Cloud Logging; 400-day retention bucket hosted).

### Layer 2: apps accept only the gateway (per-app keys)

Fixes gap 1 without changing the framework: the gateway's token key stays private to the gateway,
and `loopbackFetch` (which every call to an app goes through) **re-signs** each token with a key
derived for that app alone, `HKDF(gatewayKey, "embody-app:" + appId + ":" + keyVersion)`, after
checking the framework-issued token (signature, audience = that app, 60 s age). Each app receives
only its own derived key, so a compromised app can forge nothing for any other app; records tokens
use a second derived key. Keys rotate by bumping `keyVersion` (the app accepts current and
previous for one rollout). Framework ask: asymmetric signing (ES256 + JWKS, which
`gatewayJwtVerifier` already supports for verification) so apps hold no secret at all.

### Layer 3: apps are not reachable from the internet

Fixes gap 2. Cloud Run apps get **no `allUsers` invoker**: only the gateway's service account has
`roles/run.invoker`, and the gateway adds a Google ID token for that app's URL
(`Authorization`; the Embody token travels in `x-gateway-auth`, so they don't clash).
Ingress `internal-and-cloud-load-balancing` once the gateway sits in the same VPC (Direct VPC
egress). AWS: Function URLs with `AWS_IAM` auth, invoked by the gateway's role (SigV4). Azure:
internal ingress in the Container Apps environment. Bundled apps listen on loopback only.

### Layer 4: data isolation

- One schema and two roles per app: a NOLOGIN owner and a LOGIN runtime role with DML only, no
  access to other apps' schemas or the platform schema; `CONNECTION LIMIT`; row-level security by
  org id, serializable transactions (built, checked at startup: the host refuses to start as a
  superuser, a BYPASSRLS role or a table owner).
- Database URLs are secret references (Secret Manager / Secrets Manager / Key Vault) readable only
  by the app's runtime identity, scoped by name (`embody-app-<id>-*`), TLS with CA verification.
- Uploaded files: per-app prefixes, signed URLs of minutes, never public buckets.
- Releases and artifacts are written only by the control plane; apps never see the release log.

### Layer 5: the apps themselves meet a baseline before going live

A release is **refused** (state `failed`, reason shown) unless it passes, checked by the gateway at
`recordRelease`, whatever its source:

- **Auth**: production hosts use `gatewayJwtVerifier` (the host already rejects
  `localDevVerifier` outside development); the gateway probes the new release with no token and
  with another app's token and requires 401 before switching traffic.
- **Manifest**: every action declares effect and input schema; destructive actions are marked so
  agent guardrails apply; no action names or scopes outside the app's namespace.
- **Spec apps** (Builder and `embody-deploy spec`): no custom code at all, only the spec runtime
  image at a pinned digest, so their security is the runtime's.
- **Custom-code apps** (when the sandboxed build exists): built in an isolated builder with no
  secrets, from a lockfile; SBOM and vulnerability scan (Artifact Registry / ECR / Defender) with
  high/critical findings blocking; image signed and verified at deploy (Binary Authorization /
  Signer / Notation); run as a non-root, per-app identity with no egress by default.
  Until then, endpoint-registered apps are labelled "self-hosted: not verified by Embody" and need
  an owner to approve the first registration.
- **Runtime**: least-privilege service account per app, min instances 0, request size and time
  limits, dependency updates by rebuilding the runtime image (every spec app picks it up as a new
  revision of its release).

### Who may do what

| Action | Who | Agents |
| --- | --- | --- |
| list apps, read releases | `app:read` on the app | yes |
| CLI deploy (`POST releases`) | `deployment:submit` (role `operator` or `deployer`) on that app; a **new** app needs a workspace-level deployer grant | no |
| Admin publish | as today: operator on the app, people only | no |
| rollback | `app:rollback` on the app, people only (`requireHuman`) | no |
| bundled/hosted releases | only the gateway process at boot and `deploy.mjs` (holds the platform DB) | no |

The release log's writer is the control plane only: the platform runtime role, used by the gateway
process. Apps never see it. Every release records the actor id from the verified credential.

## Migration from today's data

1. Platform migration (idempotent, `configure-hosted.mjs platform`): create
   `embody_release_log`, hand it to the owner role, grant DML to the runtime role.
2. Backfill on boot: each catalog app without releases gets v1 from its current `activeRelease`
   (`rel_demo000001` for bundled apps) with `source` inferred (bundled ids → `bundled`, else
   `admin`).
3. Admin backfills its `deployment.releases` into the log (idempotent by `releaseId`).
4. The next boot records real digest-based releases for Kanban, CRM and Admin.
5. Rollback of this change: older images still start (they count only `embody_platform_*` tables)
   and ignore the log.

## Limits and costs (summary)

- Per gateway instance: memory ≈ total manifest size of its workspaces; per request: one PK probe +
  an in-memory filter over the workspace's apps.
- Postgres: ~1 connection per active app instance through the pooler; cells of ~1,000 apps.
- Kept releases: zero compute; storage only (a spec is KBs; an image is shared layers).
- GCS: cents per GB-month; one bucket per project.

## Built, and what is left

Where things are:

| Piece | Where |
| --- | --- |
| Release log (memory/file and Postgres `embody_release_log`), activate/markLive CAS, rollback rules, catalog and release paging, per-app keys, token re-signing, artifact store, tree digests | `packages/platform` (`@embody-apps/platform`) |
| Catalog cache with revision probe, MCP directory mode, circuit breaker | `apps/gateway/src/scale.ts` |
| Per-app keys, re-signing, deadlines, per-app rate limit, ID tokens, bundled releases at boot | `apps/gateway/src/runtime.ts`, `platform.ts` (`syncCatalog`), `identity.ts` |
| Read API `GET /w/<ws>/api/apps`, `…/apps/<app>/releases` | `apps/gateway/src/catalog-api.ts` |
| Mirror of Builder/CLI releases into the log, `publish.deploySpec` (CLI), `publish.versions`, `publish.rollbackTo`, `catalog.list` paging/search, `catalog.search` | `apps/admin/src/publish/plugin.ts`, `workspace/control.ts` |
| Cloud Run: per-app key secret, no `allUsers`, ID tokens for health and records | `apps/admin/src/publish/providers/gcp.ts` |
| Versions list for every app, paged searchable Library | `apps/admin/web/src/components/Versions.tsx`, `pages/Library.tsx` |
| Scale test, scale page | `apps/gateway/src/scale.integration.ts` (`pnpm --filter @embody-apps/gateway test:scale`), `scripts/scale-stack.mjs` |

**The CLI path as built.** No new binary was needed: the framework's own CLI calls any app's
actions, so `embody admin deploySpec --json < {"spec": …, "target": "local" | "gcp-…"}` deploys
(source `cli`), `embody admin versions` and `embody admin rollbackTo` read and roll back. The
`register` (self-hosted endpoint) path is not built; `rollbackBlocked` already handles such
releases.

**Editing any app from Admin** (built after the design): every app page has **Edit app**. Builder
and CLI apps open the Builder (as before). Code apps (Kanban, CRM, Admin) open a code editor: you
describe a change, headless Claude Code makes it in the app's folder only (file edits limited to
that folder; the only commands it may run are the app's typecheck, test and build), then Admin runs
the app's typecheck and tests and shows the changed files and diff. **Publish new version** builds
the app and restarts the local stack (`dev-local.mjs` supervises `local-stack.mjs`, restarting on
exit 75); the boot records the build as the app's next release with who asked and what for, and
keeps its source by digest, so Versions can roll a code app back (restore that source, build,
restart). Discard puts the source back. People with the operator role only; agents are refused.
Local stack only: hosted code edits need a build service (deferred). The agent uses Admin's
Anthropic key (`apps/admin/.env`) or the machine's Claude Code sign-in.

**Measured** (5,000 apps, 8.8 KB manifests, real Postgres 16 in Docker, one gateway, p50/p95 ms):

| Path | Result |
| --- | --- |
| Framework store snapshot per request (before) | 1,726 / 2,613; at times past its own 5 s query timeout |
| Cached snapshot, unchanged workspace | 0.2 / 0.4 (one primary-key probe) |
| Cold load / after one app changed | 535 once / 93, reading 1 row |
| Catalog page of 50, search (`/api/apps`) | 235 / 324 (owner), 3.4 / 7 (agent with 10 apps) |
| Route one call to one of 5,000 apps | 216 / 280 (owner), 2.7 / 4.5 (agent) |
| Versions page (200 releases) | 229 / 299 (owner) |
| MCP `tools/list`, workspace endpoint | owner (5,000 apps): directory, 52 tools, 51 / 75; agent (10 apps): 10 tools, 10 / 14 |
| MCP `tools/list`, one app's endpoint | 10 tools, 863 / 1,092 (owner: four MCP requests × the cost below) |
| Library page in the browser (5,001 apps, 5,002-grant credential) | first 50 rows 562 after load; Show more 162; search 474 including the 200 ms debounce |

The remaining cost is per credential, not per app: the framework's workspace gateway checks every
app against every grant on each request (`grants.some(hasPermission)` per app). An owner holding
both roles on 5,000 apps (10,000 grants) pays ~210 ms per request; credentials with ordinary grant
counts pay ~3 ms. The fix is framework ask 6 below. Admin's own checks use a grant index.

**Hosted** (2026-12-06): `embody_release_log` added to the Supabase platform schema, gateway image
`embody-demo@sha256:f6edcd13…` deployed (rollback target `embody-demo-00003-49b`), smoke test
passed. Kanban and CRM each show v2 (`hosted`, the image digest recorded) over v1 "Before release
tracking" (the old shared `rel_demo000001`); their rollback is read-only with the reason.

**Still to do**: OIDC sign-in, the GCS artifact store and
the cloud half of the sweeper, user-file uploads, AWS/Azure adapters, the self-hosted `register`
path, Kanban/CRM as separate services, Cloud Run internal ingress, and the framework asks.

## Framework asks

1. `GatewayStore.app(workspaceId, appId)` and a paged `apps()`; the workspace gateway resolving one
   app per request instead of a whole snapshot.
2. MCP `tools/list` cursor pagination and `list_changed`.
3. `embody deploy` / `releases` / `rollback` in `@embody/cli`, against the release API.
4. `@embody/storage` setting `search_path`/isolation per transaction, for transaction-mode poolers.
5. `issueGatewayToken` with ES256 and a JWKS endpoint, so apps verify with a public key and hold
   no signing secret; and OIDC sign-in on the workspace gateway (`oidcProvider` exists but the
   workspace gateway accepts only store credentials).
6. A grant index (or workspace-scoped roles) in the workspace gateway's per-request app filter,
   which is apps × grants today.
