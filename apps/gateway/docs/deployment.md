# Deployed demo

## Hosted profile, 2026-12-04 (live)

- Gateway: https://embody-demo-vtnbajr3sq-lz.a.run.app/w/ws_demo0001 (MCP: append `/mcp`).
  `/health` stays at the root. Unprefixed routes no longer work.
- Revision `embody-demo-00003-49b`, image
  `us-central1-docker.pkg.dev/embody-cloud/embody-test-m05-images/embody-demo@sha256:7f022468abc30c49bfbe4a4cda9c0fc4834e3c6f31a78a032d18d29b955206e2`,
  framework embody `d200894`. Same limits as before (min 0, max 1, 0.08 vCPU, 256 MiB).
- Rollback target: `embody-demo-styled-20261029` (see the rollback section below).
- Supabase: new `embody_platform` schema (owner `embody_platform_owner`, runtime
  `embody_platform_runtime` with table DML only); workspace `ws_demo0001`; credentials
  `demo-owner`, `codex-demo`, `admin-console`, expiring 2027-01-03.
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
   (call, same restricted scopes as before) and `DEMO_CONSOLE_TOKEN` (operate only), 30 days.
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
