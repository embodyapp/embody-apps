# Admin

The workspace admin dashboard, built as an Embody app. The backend is entirely Embody plugins;
`web/` is a React page that only calls this app's actions through the workspace gateway, with
your own credential. The same actions are MCP tools, so Claude or Codex can use them too.

## Where things are

The code is grouped by what it is for: **builder** (designing app drafts), **workspace** (the
workspace's apps, access and chat) and **publish** (running drafts as real apps, their versions).

```
embody.config.ts            the app definition (createAdminApp)
src/
  app.ts                    createAdminApp and the package's exports
  plugins.ts                every plugin in order, AdminOptions, ADMIN_SCOPES
  platform.ts               the gateway's catalog and credentials: caller, permissions, requireHuman
  server.ts                 standalone server (pnpm start)
  builder/                  designing app drafts
    spec.ts                 the spec format and renderer (re-exported from the spec runtime)
    schemas.ts              draft and preview entity schemas
    store.ts                draft storage helpers (drafts, latestDraft, deny)
    drafts.ts preview.ts export.ts templates.ts assistant.ts    one plugin each
    presentation.ts         the preview view's GenUI document and bindings
    preview-view.mjs        browser entry of the preview view (bundled by scripts/build-presentation.mjs)
  workspace/                the workspace control plane
    control.ts              catalog, lifecycle, access and workspace plugins
    chat.ts                 chat across every app, and the tool list it offers
  code/                     editing code apps (Kanban, CRM, Admin) from Admin: plugin.ts (code.* actions:
                            start, reply, get, discard, publish; restore for rollback), agent.ts (headless
                            Claude Code in the app's folder, its typecheck/tests/build), source.ts (kept
                            sources, diffs). Local stack only; Publish restarts it (dev-local.mjs supervises)
  publish/                  publishing, versions and rollback (docs/publish-and-clouds.md)
    plugin.ts               the publish actions and the outbox step machine
    model.ts                deployments, releases, targets, and release-history helpers
    guard.ts                asPublisher: the only way to write deployments or mark a draft deployed
    providers/              where apps run: provider.ts (interface), local.ts, gcp.ts
web/                        the React page (design rules in web/DESIGN.md)
  src/main.tsx              shell and routes
  src/api.ts                one function per admin action, plus labels
  src/workspace.ts          calling any app's tools and views through the gateway
  src/edit.ts               openEditor: Edit app → the Builder on that app's edit draft
  src/pages/                one file per route: Library, AppPage, Builder, Chat, OpenApp, Settings,
                            CodeEdit (#/apps/<id>/edit: a code app's change, its diff and checks, Publish)
  src/components/           AppView (an app's view in a frame), DeploymentSection (app page:
                            status, Versions, rollback, delete), PublishedApps (Edit or Start, on
                            the Builder and Library), publish/ (PublishStrip, ChangePlan, Steps)
```

Tests sit next to the code they cover (`builder/builder.test.ts`, `workspace/*.test.ts`,
`publish/*.test.ts`).

## Plugins

| Plugin | Actions | Rules |
| --- | --- | --- |
| `catalog` | `list`, `get` | Only apps your credential can read |
| `lifecycle` | `disable`, `enable` | Operator role for that app; revision check; admin can't disable itself |
| `access` | `list`, `issue`, `revoke` | Operator role. Issuing is for people only (agents are refused) and returns the token once. Revoking needs operator rights on every app the credential reaches; you can't revoke your own |
| `workspace` | `whoami` | |
| `drafts` | `save`, generated CRUD | Every write must carry a valid spec; only publishing may mark a draft deployed |
| `preview` | `show`, `press` | Bound to the **preview** GenUI view; buttons change sample rows only |
| `export` | `config` | Read-only `embody.config.ts` |
| `templates` | `list`, `get` | Bookings, time off, support tickets |
| `assistant` | `reply` | The Builder's designer: calls Claude from the backend, checks the spec, saves the draft and chat |
| `publish` | `targets`, `saveTarget`, `removeTarget`, `check`, `deploy`, `plan`, `edit`, `resume`, `status`, `list`, `rollback`, `delete` | People only for deploy (operator on admin), edit, rollback and delete (operator on the app; delete needs the name typed back). Steps run from the outbox: pending → provisioning → deploying → migrating → registering → live or failed. An edit publishes the next version only while its base is live; rollback goes to any earlier version. See `docs/publish-and-clouds.md` |

The control-plane plugins (`catalog`, `lifecycle`, `access`, `workspace`) read and change the
gateway's own catalog and credentials. Whoever runs the app next to the gateway passes that store:
`createAdminApp({ platform: { store } })`. The gateway forwards the caller's verified credential
id, and every action re-reads that credential and checks its grants. Without a store (tests,
tooling) these actions refuse.

App specs carry design decisions, not code: a role for each field (title, subtitle, status,
detail, hidden), a colour per status value, list grouping, and a style and "show when" rule per
button. `src/builder/spec.ts` turns them into a standard GenUI document; the web page and the preview
view share it.

## Run it locally

```sh
pnpm --filter @embody-apps/gateway dev:local
```

This starts an in-memory workspace gateway (`ws_local0001`) with Kanban, CRM and Admin on SQLite,
issues a fresh owner credential into ignored `web/.env.local`, and serves the page at
http://127.0.0.1:5181. The Builder needs `ANTHROPIC_API_KEY` in ignored `apps/admin/.env`.
Catalog state and credentials reset on restart; app data persists in `apps/gateway/.embody/local`.

```sh
pnpm --filter @embody-apps/admin test
```

Not done yet: running Admin in the hosted deployment (it needs its own database schema and an
owner credential with the admin scopes).
