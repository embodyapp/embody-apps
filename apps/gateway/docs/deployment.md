# Deployed demo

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
