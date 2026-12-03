# Kanban

A persistent multi-project task tracker built with Embody, with an experimental app-owned GenUI board. Agents track work here; the app does not start or orchestrate agents.

## Run locally

From the repository root, using Node.js 22 or 24:

```sh
pnpm install
pnpm --filter './apps/kanban' dev
```

First prepare the unpublished official GenUI candidate as described in the
[workspace setup](../../README.md#setup). The build bundles a static MCP Apps
resource; task data is supplied separately through the ordinary action result.

## Trello-style workspace

The Kanban app now owns a custom MCP Apps presentation with a Trello-style dark
board: gradient backgrounds, compact cards, ordered lists, inline creation, card
and list menus, and a two-pane card detail dialog. Existing `tracker.getBoard`
reads still return the original paginated JSON contract and open the new UI.
`tracker.getWorkspace({projectId?})` opens the same workspace with the complete
selected board, including archive state and metadata.

Implemented interactions:

- Create, rename, color, collapse, reorder, copy and archive/restore lists.
- Create cards inline or paste up to 50 titles atomically. Drag cards within and
  between lists, reorder lists, scroll at board/list edges, or use a Move menu.
- Select up to 20 cards using Cmd/Ctrl-click or Shift-click; bulk move/copy/archive.
- Edit card titles, descriptions with a safe Markdown preview, completion criteria,
  labels, assignment roster/members, start/due dates, color covers and locations.
- Add multiple checklists, check/reorder/edit items, attach HTTP(S) links, comment,
  inspect attributed activity, copy cards, create templates, and archive/restore.
- Switch between Board, editable Table, month Calendar, Timeline and Dashboard.
  Calendar drops change dates. Timeline supports week/month/quarter zoom, date-range
  dragging and range resizing. All views use the same cards and filters.
- Filter by keyword, labels, members, completion and dates. Per-actor views, filters,
  collapsed lists, stars and label display persist through the normal action path.
- Create/copy/archive boards, choose backgrounds, browse board activity, and configure
  explicit list-entry automation to complete/archive cards or apply a label.

**List membership, completion and archive state are independent.** Moving into a
list named Done does not complete a card unless a corresponding automation is
configured. The legacy task status API remains available; cancellation still
requires a reason and preserves its attributed history. Definitions of done are
now optional for ordinary cards; existing values and task relationships are kept.

The first editable open calls `tracker.prepareBoard` to initialize existing
projects. It creates deterministic default status lists, places legacy tasks,
backfills comment counts, and retains IDs, status, comments and dependency links.
The action is transactional and repeatable. Do not run the old and new hosts
against the same SQLite file. Back up the stopped database before upgrading.

The workspace reads all cards in the selected board, bounded by the existing 1000
card limit and 100 lists, rather than presenting a single 20-card page as the whole
board. The board picker displays at most 100 projects and reports truncation.
Comments and activity have separate bounded pages. Card, list and board revisions
protect edits from stale snapshots; generated updates cannot forge revisions.
SQLite still rejects overlapping transactions rather than queuing requests.

The UI uses the official MCP Apps client with an app-owned static integrity-checked
resource, authenticated tool calls, and a declared callable-target allowlist.
Resources are versioned at `ui://kanban/board@2.0.0` and
`ui://kanban/workspace@2.0.0`; reopen existing widgets after restarting the gateway.
No custom transport, browser credentials or data-bearing executable HTML is added.
Kanban, CRM and Trello share the Embody palette and locally bundled brand fonts.
Brand primitives live in `packages/codex-theme/brand.css`; workspace components
live in `packages/kanban-design/theme.css`.

Run a **disposable** browser preview, without opening the user's database:

```sh
pnpm --filter './apps/kanban' preview:browser
```

Open the printed loopback URL. Its synthetic board disappears when the process
stops. The browser regressions use the same opaque-iframe Apps bridge with
throwaway SQLite data:

```sh
pnpm --filter './apps/kanban' test:browser
```

The implementation is not full Trello service parity. Assignment names do not grant
access or send invitations. Private Inbox, Planner/external calendars, board-level
sharing/roles, notifications/watch delivery, file/image storage, Map, external
Power-ups and advanced automation are not implemented. Attachments currently store
links, covers are colors, and descriptions support a bounded Markdown subset.
Board/list/card cross-board moves remain restricted by the existing dependency and
immutable-project policy; the API supports cross-board card copies. Display
preferences are non-sensitive organization-visible records with owner-only writes,
not a private-storage mechanism. See the [coverage report](docs/trello-parity-progress.md)
for the delivered scope and remaining work.

### Codex connection

With `dev:gateway` running, register the transparent MCP transport using a supported
absolute Node executable path:

```sh
codex mcp add kanban -- /absolute/path/to/node /absolute/path/to/embody-apps/apps/kanban/scripts/codex-mcp.mjs
```

The adapter reads the rotating app-local credential file when it starts. Credentials
are not saved in Codex configuration. Unlike this candidate's tools-only Embody CLI
bridge, it forwards initialization and resources unchanged. Restart/reconnect the
Codex MCP server after restarting the gateway. The adapter connects to the shared
`/mcp` endpoint for both Kanban and CRM. Tool names include
`kanban__tracker_get_board` and `crm__workspace_get_workbench`; both widgets use
these shared-endpoint names. The ignored `.embody/codex-mcp-observation.json` records
only client capabilities and protocol method names for diagnostics.

On 2026-10-25, Codex CLI/backend `0.162.0-alpha.17.2` successfully discovered all 18
Kanban tools through this connection. Its status/discovery connection advertised
elicitation, but no `io.modelcontextprotocol/ui` extension; Embody consequently
returned no UI resources or presentation metadata. Temporary tests with
`enable_mcp_apps` and `mcp_2026_07_28` did not change that discovery handshake.
The installed protocol includes MCP Apps presentation fields, but that alone does
not prove desktop rendering. The running desktop control socket was unavailable,
and automated access to the Codex UI was blocked. A desktop reconnect and native
`tracker_get_board` invocation are still required; interactive chat UI is unverified.

Health: `http://127.0.0.1:3031/health`  
Development discovery: `http://127.0.0.1:3031/__inspector/manifest`

The official Embody development inspector binds only to loopback. **Do not expose it remotely.** `dev` builds and loads the compiled config because the scaffold's native Node loader does not resolve `.js` imports to TypeScript source. Restart after source changes. Stop with Ctrl-C.

Data lives in `apps/kanban/.embody/kanban.sqlite` and survives restart. A separate conventional host (without the CLI inspector) runs with:

```sh
pnpm --filter './apps/kanban' start
```

`start` loads an optional app-local `.env` and defaults to the same port/database. Do not run both hosts against that database simultaneously. See `.env.example` for secret-free variable names.

## Implemented

- Projects; tasks with definitions of done, optional nested subtasks, and ID-based blockers.
- `todo`, `in_progress`, `done`, `canceled`; explicit state changes with no completion cascade or blocker/child gates.
- Same-project/org references, immutable project membership, unique blockers, cycle prevention, restrictive owner-only deletion.
- Append-only, caller-attributed comments. Cancellation/reason edits and reopening preserve attributed decision history transactionally.
- `tracker.addComment` and bounded `tracker.getTaskContext`, plus generated entity CRUD/list operations subject to hooks and scopes.
- Stable chronological comment pagination using a server-owned per-task ordering key.

A canceled blocker **remains unresolved**. Only `done` resolves it; removing a dependency is an explicit update. Reopening canceled tasks requires `cancellationReason: null`. Add an explanatory comment when changing the decision; the automatic history preserves the prior reason.

## Use Embody's interfaces

Inspect schemas before calling targets. Kernel/inspector targets are `tracker.project.create`, `tracker.task.update`, `tracker.addComment`, etc. Payloads and workflows are in [the plan](docs/plan.md).

The local inspector can execute them for development using its existing Embody endpoint, for example:

```sh
curl -fsS http://127.0.0.1:3031/__inspector/execute \
  -H 'Content-Type: application/json' \
  -d '{"target":"tracker.project.create","input":{"data":{"name":"My project"}}}'
```

Use the returned `id` in task `projectId`. Generated list operations accept `filter`, `limit` (1–100), and `offset`. Read comments with `filter: {taskId: "<task-id>"}` and the default ascending sort.

`getTaskContext` accepts `{taskId, childrenOffset?, childrenLimit?}` and returns the task, project, all blocker records, `unresolvedBlockerIds`, `isBlocked`, a direct-child page, `childrenTruncated`, and nullable `nextChildrenOffset`. Default child limit is 20; maximum is 100. Comments are a separate paginated read, not embedded recursively.

### Local authenticated gateway and CLI

Stop `dev` or `start` first, then run from the repository root:

```sh
pnpm dev:gateway
```

This starts the official Embody Gateway on loopback port **3032**, JWT-authenticated Kanban on **3031**, and CRM on **3033**, with their existing separate SQLite databases and no inspector routes. Disposable human-owner credentials are generated into the ignored, mode-0600 `apps/kanban/.embody/dev-cli.env`; they rotate on every restart. In another terminal:

```sh
cd apps/kanban
source .embody/dev-cli.env
pnpm exec embody apps list
pnpm exec embody apps inspect kanban
pnpm exec embody kanban task list --output json
```

Do not share this owner credential or expose either listener remotely. Owner credentials do not bypass relationship or append-only history policies.

The shared-gateway integration test verifies MCP discovery, reads and GenUI resources for both apps, as well as agent attribution of CRM writes. Remote deployment and production remain unverified. App-scoped MCP endpoints remain available for ordinary calls; the current widgets target shared-endpoint tool names.

## Limits and verification

SQLite only; maximum 1000 tasks/project and 100 blockers/task. Overlapping SQLite requests can fail rather than queue. Read-modify-write blocker edits are not compare-and-swap. PostgreSQL production isolation is unverified and `start` refuses `DATABASE_URL`.

```sh
pnpm check
```

Integration/runtime tests cover schema/defaults, partial-update preservation, tenant/project isolation, paginated relationships, cycles beyond 100 records, concurrent conflicting edits, deletion, blockers, authorship, permissions, rollback, context bounds, host health/discovery, restart and offline backup restore, plus GenUI board pagination, safe text output, resource metadata, host discovery and persisted moves. The separate browser regression covers the interactive journey.

- [Trello parity implementation coverage](docs/trello-parity-progress.md)
- [Trello parity plan](docs/trello-parity-plan.md)
- [Original task-tracker specification](docs/plan.md)
- [Installed framework contracts and blockers](docs/framework-contracts.md)
- [Commands, results and requirement-to-test evidence](docs/verification.md)
- [Local operations and future deployment checklist](docs/operations.md)
