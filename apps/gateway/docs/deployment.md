# Deployed demo

## One service per app (2026-12-06)

**Live since 2026-12-06 16:53 UTC.** Gateway `embody-demo-00007-dut` serves 100% (no bundled apps);
Kanban v3 `e-app-kanban0001-rel-f37fa053241c`, CRM v3 `e-app-crm00001-rel-022edd097090` (image
releases, live in Admin's Versions), Admin `embody-admin-00002-9bb`. **Rollback target:
`embody-demo-00004-4rm`** (bundled Kanban/CRM, secret version 3). Backup taken first:
`~/embody-backups/embody-demo-20261206T163938Z.dump` (kanban, crm, platform). Images, all in
`europe-north1-docker.pkg.dev/embody-cloud/embody`: `embody-gateway@sha256:6cf3e2fbfc5e…`,
`kanban@sha256:22bb3da649ee…`, `crm@sha256:126ab48c9ccf…`, `admin@sha256:999a93b8d31a…`.

Live checks after the switch: owner 95 tools, agent 26 (before: 88/26; the 7 new owner tools are
Kanban v2's `delete_board`, `set_default_board` and `workspace_setting_*`, shipped with this
release by decision); the existing board and the 7 CRM accounts are visible; the four GenUI
resources match the local build byte for byte (CRM's two unchanged from before; Kanban's changed
with Kanban v2: `c84cf75b…`, was `0f1bd41e…`); a won deal in `ws_cutover01` through the live gateway
created its onboarding handoff; every service is min 0. `ws_cutover01` (smoke workspace, its own
data, tokens expiring 2026-12-08) is kept for the next release's no-traffic smoke.

### Layout

All in GCP project `embody-cloud`, `europe-north1`, every service min 0:

| Service | Image (`europe-north1-docker.pkg.dev/embody-cloud/embody/…`) | Runs as | Who may invoke | Holds |
| --- | --- | --- | --- | --- |
| `embody-demo` (gateway; 1 vCPU, 512 MiB, concurrency 20, max 1) | `embody-gateway` | `embody-demo-run` | public (MCP clients; it authenticates every request) | gateway key, platform runtime URL (`embody-demo-runtime`) |
| `e-app-kanban0001-<release>` | `kanban` | `embody-app-runtime` | `embody-demo-run`, `embody-deployer` | Kanban's own key, `embody_kanban` runtime URL (`embody-app_kanban0001-*`) |
| `e-app-crm00001-<release>` | `crm` | `embody-app-runtime` | `embody-demo-run`, `embody-deployer` | CRM's own key, `embody_crm` runtime URL (`embody-app_crm00001-*`) |
| `embody-admin` | `admin` | `embody-deployer` | `embody-demo-run` | Admin's own key, the gateway key (Publish derives app keys), `embody_admin` and platform runtime URLs (`control-admin-runtime`) |

- The four images come from one build (`apps/gateway/Dockerfile`, `--target gateway|kanban|crm|admin`;
  `scripts/release-images.mjs`), framework embody `d0f2454` (pinned in `prepare-release.mjs`).
- The gateway runs no app. It reaches an app only when its **HTTPS** endpoint is in the workspace
  catalog (`remoteApps: 'https'`), with its Google ID token (Cloud Run IAM) and a 60-second token signed
  with that app's own key. Its catalog store refuses private (loopback) endpoints.
- Kanban and CRM are **image releases** in Admin (Versions, rollback; see
  `docs/publish-and-clouds.md`, "Image releases"), with their old catalog ids `app_kanban0001`,
  `app_crm00001`, so tokens and grants are unchanged. Each release is its own service
  (`e-<app id>-<release id>`, min 0, max 2, 1 vCPU / 512 MiB, billed only during requests).
- Each app runs its outbox during its own requests (no idle worker): CRM's won deal creates the
  onboarding handoff before the call returns.
- Admin's web page is **not** served from the cloud. It stays the local page
  (`pnpm --filter @embody-apps/admin web` with `ADMIN_GATEWAY_URL` = the gateway, `ADMIN_WORKSPACE`,
  `ADMIN_TOKEN` = `ADMIN_CONSOLE_TOKEN`), whose dev server adds the token server-side. Why: serving it
  publicly needs a sign-in the workspace gateway doesn't have yet (OIDC is a framework ask); putting a
  token in a public page, or a static page with a token prompt, would be less safe than today.
- No data moved: Kanban and CRM use the same schemas and runtime roles; Admin got a new
  `embody_admin` schema (owner `embody_admin_owner`, runtime `embody_admin_runtime`).

### Cutover (no downtime)

From the repository root, Node 24, `GATEWAY_ENV_FILE` = the hosted env file (it lives in the
`embody-apps-hosted` checkout), `ROOT_ENV_FILE` = that checkout's root `.env`:

1. **Back up**: `pg_dump -Fc -n embody_kanban -n embody_crm -n embody_platform` to `~/embody-backups/`.
2. **Admin's data and operator**: `configure-hosted.mjs admin-database`, then `admin-credential`
   (`ADMIN_CONSOLE_TOKEN`: a person with operator on Admin, Kanban and CRM; the demo owner and agent
   get nothing new, so their tool lists don't change).
3. **Images**: `release-images.mjs europe-north1-docker.pkg.dev/embody-cloud/embody`.
4. **Admin**: `deploy-apps.mjs admin`: the `embody-admin` service, only the gateway may invoke it,
   then its catalog entry (`app_admin0001`, the manifest the service serves). The serving gateway
   (bundled revision) already reaches catalogued HTTPS apps.
5. **Kanban and CRM, staged**: `deploy-apps.mjs stage kanban` and `stage crm`: their database URLs
   go into `embody-app_<id>-database-url`; through Admin, the GCP target is saved and checked, and
   each image release starts with `activate: false`. The services answer `/health`; the catalog
   still points at the bundled hosts. Check each directly: `/health` with an ID token, and a
   gateway-signed call (step 6 does both through a gateway).
6. **Gateway, no traffic**: `configure-hosted.mjs smoke-workspace <kanban URL> <crm URL>` makes
   `ws_cutover01`, whose catalog points at the staged services, and smoke tokens in
   `<env file>.cutover`. Then `deploy.mjs <gateway image> --no-traffic --tag=split` and
   `GATEWAY_ENV_FILE=<env file>.cutover smoke.mjs https://split---embody-demo-vtnbajr3sq-lz.a.run.app/w/ws_cutover01 --won-deal`
   and `verify-brand.mjs` against the same URL. (`ws_demo0001` can't be smoked there yet: its
   catalog still points at loopback hosts, which only the bundled revision has.)
7. **Rollback test** (no traffic): tag the serving revision (`--update-tags=old=<revision>`), smoke
   `https://old---…/w/ws_demo0001` (read-only), then `--remove-tags=old` before step 8 (see Risks).
   (The bundled revision resolves catalogued HTTPS apps only in its own workspace, `ws_demo0001`, so
   it can't be smoked on `ws_cutover01`; the gateway-only one resolves them in the caller's workspace.)
8. **Ask, then switch** (seconds apart): `deploy-apps.mjs activate kanban`, `activate crm`, then
   `gcloud run services update-traffic embody-demo --region=europe-north1 --to-revisions=<new>=100 --project=embody-cloud`.
9. **Verify**: `smoke.mjs https://embody-demo-vtnbajr3sq-lz.a.run.app/w/ws_demo0001`,
   `verify-brand.mjs`, the won-deal check (step 6's command against the live URL and `ws_cutover01`),
   and `gcloud run services list --project=embody-cloud`.

### Rollback

- **Gateway**: `gcloud run services update-traffic embody-demo --region=europe-north1 --to-revisions=<previous>=100 --project=embody-cloud`.
  The bundled revision works with the catalog pointing at the HTTPS services, and when it boots it
  re-registers its bundled Kanban and CRM (its own copies, same data). To go forward again: shift
  traffic back, then `deploy-apps.mjs activate kanban` and `activate crm` (they switch the catalog
  back to the live image releases).
- **Kanban or CRM**: Admin → the app → Versions → Roll back (or `publish.rollbackTo`). The kept
  release's service starts again (cold start) and the catalog switches; data is not touched.
- **Admin**: `gcloud run services update-traffic embody-admin --region=europe-north1 --to-revisions=<previous>=100 --project=embody-cloud`
  (`deploy-apps.mjs admin` prints it).

### Costs and risks

- **Cold starts**: each app scales to zero on its own. The first call after idle wakes the gateway
  and then that app: up to two cold starts in a row (each a few seconds; the bundled gateway at
  0.08 vCPU took about a minute). Every service has 1 vCPU with startup boost, billed only while it
  serves requests; no service has a minimum instance. Measured: Admin through the old gateway, both
  cold, 50 s; warm calls 0.2–0.5 s.
- **Why the gateway went from 0.08 to 1 vCPU**: below 1 vCPU Cloud Run allows one request per
  instance, so an MCP client's parallel requests start a second instance, and MCP sessions live in
  instance memory: the client then gets "Session not found". One instance with concurrency 20
  keeps the session. Free tier covers 180,000 vCPU-seconds a month; the demo uses a small part.
- **Per-call hop**: gateway → app is an HTTPS call with an ID token (cached 45 minutes), instead of
  loopback.
- **Kept releases** cost nothing while stopped (min 0). Secret Manager: a few secrets per app.
- **Do not open the old bundled revision while the new one serves** (a tag URL, or traffic): its
  boot re-registers the bundled Kanban and CRM in `ws_demo0001`, and the gateway-only revision then
  can't reach them (it calls HTTPS only) until `deploy-apps.mjs activate …` is run again.
- Admin holds the gateway's signing key (Publish derives every app's key from it). It runs as the
  deployer, is invocable only by the gateway, and its config secret is not named `embody-*`.
- **Found, not fixed**: `embody-app-runtime` may read every `embody-*` secret (infra/gcp), and that
  includes `embody-db-admin` (the database admin URL). Published apps' code can't read it today (the
  spec runtime and Kanban/CRM don't), but the condition should be narrowed to `embody-app_*`.


## Hosted profile, 2026-12-04 (live)

- Gateway: https://embody-demo-vtnbajr3sq-lz.a.run.app/w/ws_demo0001 (MCP: append `/mcp`).
  `/health` stays at the root. Unprefixed routes no longer work.
- Revision `embody-demo-00003-49b`, image
  `us-central1-docker.pkg.dev/embody-cloud/embody-test-m05-images/embody-demo@sha256:7f022468abc30c49bfbe4a4cda9c0fc4834e3c6f31a78a032d18d29b955206e2`,
  framework embody `d200894`. Same limits as before (min 0, max 1, 0.08 vCPU, 256 MiB).
- Rollback target: `embody-demo-styled-20261029` (see the rollback section below).
- Supabase: new `embody_platform` schema (owner `embody_platform_owner`, runtime
  `embody_platform_runtime` with table DML only); workspace `ws_demo0001`; credentials
  `demo-owner`, `codex-demo`, `admin-console`, expiring 2027-01-03. (`admin-console` served the
  old console's REST routes, since removed; it is no longer issued and should be revoked.)
- Org rename moved 48 Kanban and 40 CRM entities plus 148 outbox rows from `demo`.
  Backup taken first: `~/embody-backups/embody-demo-20261203T113920Z.dump` (restore-tested).
- Live checks passed: owner 88 tools, agent 26 tools, GenUI resources byte-identical to the
  styled release, admin listing with the console token, existing board and 7 CRM accounts visible.

The details below describe the 2026-10-29 reference deployment, now replaced.

Deployed 2026-10-29 to GCP project `embody-cloud`.

- Gateway: https://embody-demo-vtnbajr3sq-lz.a.run.app
- Health: https://embody-demo-vtnbajr3sq-lz.a.run.app/health
- MCP: https://embody-demo-vtnbajr3sq-lz.a.run.app/mcp
- App-scoped MCP: append `/kanban` or `/crm` to the MCP URL.
- Cloud Run: `embody-demo`, `europe-north1`, revision `embody-demo-styled-20261029`, serving 100% of traffic.
- Service minimum: 0 (default); service maximum: 1.
- Resources: 0.08 vCPU, 256 MiB, concurrency 1, first generation.
- Request-based billing / CPU throttling, no startup CPU boost.
- Image: `us-central1-docker.pkg.dev/embody-cloud/embody-test-m05-images/embody-demo@sha256:f8a02d9063faf798ae040ae34bce9500afcb0c4cf531c40e92b5a903c7b40db7`.
- Supabase: project `bmjipcpcbmxectohujni`, Stockholm session pooler; dedicated
  `embody_kanban` / `embody_crm` schemas and non-owner runtime roles.
- Only runtime credentials are mounted from Secret Manager. The administrator
  password stays in the local root `.env`, never in the image or deployed secret.
- Remote database started empty. Existing local application databases were untouched.

The original cross-app fictional demo was subsequently loaded on 2026-10-29:
6 companies, 8 contacts, 6 pipeline leads, 6 hosting opportunities, and the
**Embody · Customer delivery** board with 5 lists and 14 linked cards. Board ID:
`306cc258-c0b4-481c-83da-80a26e264986`. Lumen's won-opportunity event produced its
onboarding handoff. Reads through the configured restricted MCP connection passed,
and a loader rerun preserved the same records without creating additional cards
or customers. See [the demo flow](../../../docs/cross-app-demo.md).

## Styled release, 2026-10-29

The deployed Kanban and CRM views now use the shared Embody palette, headers,
controls and locally embedded Outfit / Plus Jakarta Sans fonts. Trello is styled
in this workspace but is not hosted by this two-app gateway.

The sanitized Linux/amd64 image was built from the current source and frozen
root lockfile. Its four UI resources matched local HTML byte-for-byte. After
rollout, authenticated MCP reads through the existing gateway URL returned the
same SHA-256 values:

| Resource | SHA-256 |
| --- | --- |
| Kanban board and workspace | `0f1bd41e9aeab7bd54063dba401ab0b8ee8c27a6329e63e417e0240a241d08ea` |
| CRM pipeline | `348dd68f13fd2e37c334b8ce63c6cc0e7710cba943825b473e3ccf8183697e72` |
| CRM sales workbench | `d5ff894f9be7178dee34b5d9321f3c27afb0678ea8aaaeeb49a2b034a8b46a83` |

Live owner and restricted-agent smoke checks also passed: catalog discovery,
Kanban/CRM reads, UI resources, unauthenticated denial and agent-delete denial.
These checks created no business records.

Repeat this read-only comparison after building locally:
`node apps/gateway/scripts/verify-brand.mjs` (Node 24). Reopen existing app views
to load the updated resources. The image-only rollout retained the existing
database, secret version and service limits. The prior image remains available
for rollback at digest
`sha256:e05ab69d519b96c67b187b2297b7a3c0c71cc4e0db3ed1e7535cea9bcd5228b3`.

## Connect locally

Use Node 24 and the existing workspace installation. From the repository root:

```sh
node apps/gateway/scripts/client.mjs apps list
node apps/gateway/scripts/client.mjs kanban task list
# Owner access, only when needed:
node apps/gateway/scripts/client.mjs --owner apps list
```

The helper reads the gateway URL and appropriate token from ignored
`apps/gateway/.env` (mode 0600). It never passes tokens in command arguments.
Owner and restricted agent credentials are separate and expire 30 days after
provisioning; expiration timestamps are in `GATEWAY_CREDENTIALS_JSON` locally.

For a stdio MCP client, use a supported Node executable with arguments:

```json
{
  "command": "node",
  "args": ["/Users/nimrodfeldman/playground/embody-apps/apps/gateway/scripts/client.mjs", "mcp"]
}
```

This bridge preserves negotiated MCP Apps/GenUI resources. It defaults to the
restricted agent credential. HTTPS clients may connect directly to `/mcp` using
that credential in their secret facility. The service URL is an API gateway,
not a standalone Kanban/CRM browser website. The existing `kanban` MCP entry in
`~/.codex/config.toml` now launches this deployed helper with the restricted agent
credential and a 120-second startup timeout. Its gateway URL is explicitly pinned
to the live service; existing per-tool approval settings are preserved. Reconnect
an already-running MCP session to load the new launch configuration.

## Verification evidence

- Kanban: 35 tests passed; CRM: 18 tests passed; gateway: 2 tests passed.
- Disposable real PostgreSQL integration passed: authenticated MCP and GenUI,
  restricted catalog/action denial, direct-host denial, schema isolation and RLS,
  conflicting graph edits across independent pools, local CRM event draining,
  restart persistence.
- Production Linux/amd64 image passed read-only Supabase owner/agent MCP/GenUI
  smoke tests at 0.08 CPU and 256 MiB. Local emulated startup took 63 seconds;
  observed container memory after the test was about 145 MiB. This is a local
  measurement, not a Cloud Run cold-start benchmark.
- Live HTTPS smoke passed: owner catalog 88 tools, restricted agent catalog 26
  tools, Kanban/CRM reads, GenUI reads, unauthenticated discovery denial, missing
  inspector and denied agent deletion. Smoke tests created no business records.
- Live CLI `apps list` returned `kanban` and `crm`; `kanban task list` returned `[]`.
- Live stdio MCP bridge passed tool discovery, a CRM read and GenUI resource read.
- The styled release passes root `pnpm check` and all ten existing browser tests.
  Trello's missing presentation and existing type/build issues were repaired.

Scale-to-zero configuration is verified; actual idle instance count was not
observed over a full idle interval. Standalone MCP GET streams return 405 to avoid
pinning idle compute. After a Cloud Run instance restart, clients must reconnect
and reinitialize their MCP session. Supabase Free can pause after inactivity;
that requires resuming the project. Failed local event drains are retried on a
later request; no scheduled worker or backup service was added for this demo.

## Operations

Runtime identity: `embody-demo-run@embody-cloud.iam.gserviceaccount.com`.
Secret: `embody-demo-runtime`, pinned version 1, with secret-specific accessor
permission for that identity. To rotate credentials, update reviewed local
configuration and redeploy a new secret version; retire old revisions. Never
upload `DEMO_OWNER_TOKEN`, `DEMO_AGENT_TOKEN` or the admin connection to the image.

The public Supabase CA is bundled with certificate verification enabled. Source:
https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
SHA-256 certificate fingerprint:
`80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`.

Cloud Build could not read its source archive using the default compute identity.
The image was built locally and pushed with a temporary registry login instead;
no broad builder permissions were added.

## Switching to the hosted profile

Run from the repository root with Node 24, after `pnpm --filter @embody-apps/gateway... build`.
Every step reads the admin connection from the root `.env` and writes generated values to
ignored `apps/gateway/.env` (mode 0600). No step prints a secret, and each can be re-run.

1. **Back up** the app schemas (Supabase dashboard backup, or `pg_dump -n embody_kanban -n embody_crm`).
2. **Platform schema:** `node apps/gateway/scripts/configure-hosted.mjs platform`
   creates `embody_platform`, a `NOLOGIN` owner and a runtime role with table DML only, and
   the three platform tables. App runtime roles get no access to it, and it gets none to theirs.
3. **Credentials:** `node apps/gateway/scripts/configure-hosted.mjs credentials` creates
   `ws_demo0001` and issues `DEMO_OWNER_TOKEN` (call + operate), `DEMO_AGENT_TOKEN`
   (call, same restricted scopes as before), 30 days.
   It removes `GATEWAY_CREDENTIALS_JSON` and `DEMO_ORG_ID` from the local file.
4. **Org id:** `node apps/gateway/scripts/configure-hosted.mjs rename-org` moves every
   `org_id = 'demo'` row in both app schemas to `ws_demo0001`, one transaction per schema,
   checking row counts. It refuses to merge into an id that already has rows. Run it right
   before the deploy; the old revision sees no data afterwards.
5. **Deploy:** build and push the image as before, then `node apps/gateway/scripts/deploy.mjs <image@sha256:…>`.
   It prints the current revision (the rollback target) before changing anything, uploads a
   new secret version with `DEMO_WORKSPACE_ID`, the three database URLs and the signing key,
   and writes `EMBODY_GATEWAY_URL=https://…/w/ws_demo0001` locally. On first boot the gateway
   adds Kanban and CRM to the catalog; later boots only refresh their registration.
6. **Verify:** `node apps/gateway/scripts/smoke.mjs https://embody-demo-vtnbajr3sq-lz.a.run.app/w/ws_demo0001`
   (owner + agent MCP, GenUI, admin listing with the console token), then
   `node apps/gateway/scripts/verify-brand.mjs`.
7. **Clients:** MCP is now `…/w/ws_demo0001/mcp`. `client.mjs` picks the new URL up from
   `apps/gateway/.env`; update any client that pins the old URL, such as the `kanban` entry in
   `~/.codex/config.toml`, and give clients the new tokens.

**Rollback:** `gcloud run services update-traffic embody-demo --region=europe-north1 --to-revisions=<previous>=100 --project=embody-cloud`
restores the old revision with its old secret version. Then move the data back with
`UPDATE … SET org_id = 'demo' WHERE org_id = 'ws_demo0001'` per table (or restore the backup).
The old revision's env credentials expired on 2026-11-28, so they need renewing to be usable.
The platform schema can stay; nothing else reads it.

**Limits:** keep max instances at 1 for this demo. Bundled apps bind fixed loopback ports
(18081, 18082), so overlapping revisions register identical endpoints. The platform schema
shares the app database (schema- and role-level isolation, not a separate database).
