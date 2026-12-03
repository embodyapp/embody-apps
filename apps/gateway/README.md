# Demo gateway deployment

One Cloud Run service hosts the authenticated Embody gateway and loopback-only
Kanban/CRM production hosts. PostgreSQL uses separate schemas and non-owner roles,
serializable transactions, and request-bound event draining. There are no inspector
routes, remote registration routes, background polling workers or MCP GET streams.
MCP POST, app-scoped MCP, CLI, and negotiated GenUI resources use the gateway.
Clients must reinitialize their MCP session after an instance restart.

From the repository root, with Node 24 and the pinned pnpm:

```sh
pnpm --filter @embody-apps/gateway... build
```

Provide the Supabase session-pooler connection in the root ignored `.env`, as
`DATABASE_URL` or `host`, `port`, `database`, `user`, `SUPABASE_PASSWORD` fields.
Then run `node apps/gateway/scripts/configure.mjs` from the root. It creates only
`embody_kanban` / `embody_crm` schemas and their dedicated roles. Existing schemas
with different owners are rejected. Generated runtime credentials and owner/agent
tokens are retained in ignored `apps/gateway/.env` with mode 0600; never print,
commit, upload the admin password, or include that file in the container image.
The owner and restricted agent credentials expire after 30 days.

Start with `pnpm --filter @embody-apps/gateway start`. The separate existing app
entry points keep their SQLite guards; this deployment uses the verified lower-level
Kernel/createHost assembly with PostgreSQL, not development mode.

To validate against a disposable loopback PostgreSQL server:

```sh
DEMO_TEST_DATABASE_URL=postgresql://postgres:TEST_PASSWORD@127.0.0.1:55439/postgres \
  pnpm --filter @embody-apps/gateway test:postgres
```

This test resets only `embody_kanban` and `embody_crm` in that disposable database.
It verifies actual PostgreSQL MCP/GenUI calls, scope denials, RLS/schema isolation,
concurrent graph edits, local event handling, and restart persistence.

Create a sanitized build context with:

```sh
node apps/gateway/scripts/prepare-release.mjs /tmp/embody-demo-release
```

Only selected source packages and the pinned framework snapshot are copied;
local databases, credentials, generated outputs and logs are excluded.
Deploy the image with min instances 0, max instances 1 and request-based billing.
The service needs only runtime database URLs, hashed credential records and its
signing key from Secret Manager. It never needs the Supabase admin password.

The combined container shares memory and a service identity across its apps.
This is a single-organization demo. Failed event drains retry on a subsequent
request; it does not promise scheduled work while no requests arrive. There are
no durable workflow definitions in the deployed apps; the launcher refuses to
start if one is introduced without a request-bound runner.

Live deployment and connection instructions: [docs/deployment.md](docs/deployment.md).
