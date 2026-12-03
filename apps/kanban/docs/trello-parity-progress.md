# Trello parity implementation coverage

Updated 2026-10-29. This is a substantial first implementation, not completion of
all seven phases of the [plan](trello-parity-plan.md).

## Delivered

| Area | Implemented behavior | Evidence |
| --- | --- | --- |
| Board shell | Gradient background, title, view switcher, avatars, filters, star, board switcher/menu, bottom navigation | Real Chrome visual inspection of disposable preview; narrow-layout browser regression |
| Persisted lists | Create, rename, order, collapse, color, copy, sort, archive/restore, bulk archive/move cards | Kernel and browser journeys; revision tests |
| Cards and dragging | Inline/title-only creation, atomic multiline paste, same-list order, cross-list placement, list reorder, optimistic preview/rollback, edge scroll, keyboard Move alternatives | Persisted move/order tests and browser drag journeys |
| Selection | Cmd/Ctrl and Shift selection, maximum 20, atomic move/copy/archive | Kernel stale-selection rollback and browser multi-card move |
| Card detail | Dialog, editable title, safe description Markdown subset, task-specific fields, metadata popovers, activity pane | Real Chrome visual inspection and browser edit/draft journeys |
| Metadata | Board labels, label strips/text, assignment roster and members, start/due dates, completion, color covers, location text | Kernel validation through generated CRUD and browser label/member/date journeys |
| Checklists | Multiple checklists, progress, check items, edit/remove/reorder items | Kernel persisted content and browser checklist journey |
| Discussion | Caller-attributed append-only comments, persisted preview count, paginated comments/activity, comments-only toggle | Authorship regressions, comment-count/copy tests, browser discussion journey |
| Copy/archive | Card templates, card/list/board copies, card/list/board archive/restore; board copy remaps internal task references | Kernel copy/archive/relationship assertions and browser restore journey |
| Alternate views | Editable Table; month Calendar with due-date drops; list-grouped Timeline with week/month/quarter zoom, date drag and resizing; current-state Dashboard charts | Shared records; browser view/filter/date journey; further interaction coverage listed below |
| Preferences | Views, filters, collapse, star and label text persist per actor | Kernel owner-write/actor-read behavior and browser reopen coverage |
| Automation | Explicit list-entry rules: complete, archive, add label; enable/disable/remove; transactional execution log in activity | Kernel execution/idempotence and browser complete-on-list-entry journey |
| Compatibility | Existing getBoard JSON and status/cancellation APIs retained; title-only cards now allowed; getWorkspace provides complete board | Original regressions retained with deliberate schema/version updates |
| Transport | Official Apps client, strict CSP/static resource, two v2 view URIs, explicit tool allowlist | Authenticated gateway creation/move/resource tests and opaque-iframe browser tests |

## Data and safety decisions

- Existing projects become boards. `prepareBoard` initializes lists/placements
  transactionally and idempotently, preserving task/project IDs, relationships,
  comments and cancellation decisions. It runs only through an explicit mutation
  target, never hidden inside `getWorkspace`.
- The widget requests preparation when opening an unprepared board. This needs
  write permission. A principal unable to prepare legacy data receives an error;
  it is not shown a misleading successful migration.
- Completion reflects legacy `done` status, while list placement is independent.
  Explicit task cancellation still requires and records a reason. Archive does not
  mean cancel, and dropping into Done does not complete without a configured rule.
- Metadata uses the installed Embody transaction/entity path. Update hooks cannot
  mutate already-normalized persisted patches in this framework version. Guarded
  metadata-only entity updates increment server-owned revisions in the same
  transaction. No direct business-table writes or undocumented framework calls.
- List/card/board edits reject stale revisions. Direct generated CRUD cannot forge
  revisions, foreign labels, duplicate checklist IDs, foreign list membership or
  invalid date ranges. Generated CRUD remains subject to the existing scope model.
- The UI serializes bridge calls. An uncertain mutation or a successful mutation
  followed by a failed refresh requires reconciliation before another save. Drafts
  are not overwritten by an unsolicited tool result.
- Assignment is a display/work-allocation roster. It is explicitly not membership,
  authorization, invitation or a public sharing setting.
- Display preferences are organization-visible, non-sensitive UI state with
  actor-owned writes; they are not represented as private storage.
- The database limit remains 1000 tasks/project, with 100 lists. `getWorkspace`
  fetches complete bounded boards and rejects overflow; it does not manufacture
  whole-board counts from a truncated task page. This is suitable for the current
  SQLite app, not a claim of large-board streaming support.
- The static resource remains under the installed 1 MiB resource limit. Data is
  separate. External network access stays disabled in the widget. Attachments are
  ordinary HTTP(S) links opened separately, not uploaded files or image previews.

## Remaining work and concrete dependencies

| Area | Remaining work | Dependency or limitation |
| --- | --- | --- |
| Private Inbox | Private capture, split/resizable pane, sending into boards | Installed generated entity reads are tenant-scoped and have no record-read policy hooks. An actor-only private Inbox requires a supported read-authorization mechanism; organization-visible records would not meet the privacy requirement. |
| Sharing and board roles | Invitations, board-specific roles/visibility, share links | Existing generated project/task reads remain organization-scoped. UI-only membership checks would leave ordinary tool reads able to bypass board privacy. Requires server-enforced read authorization and an invitation/auth service. |
| Planner | Personal scheduling, time blocks, external calendar synchronization | Requires calendar-provider connection, tokens/scopes, timezone/conflict rules and durable sync. No provider credentials or calendar connection were configured. |
| Notifications/watch | Subscriptions, unread state, background delivery | Requires recipient authorization/private reads and a selected delivery service for outbound notifications. |
| Files and image covers | Upload/download/storage, image thumbnails, image covers | Requires a storage adapter with authenticated access, file limits and CSP/resource-domain policy. Current covers are colors and attachments are links. |
| Map | Geocoding and interactive provider-backed map | Requires a map/geocoding provider, resource/network policy and location disclosure rules. Current location text is editable but no fake map is displayed. |
| Power-ups | Real integrations/configuration | Requires concrete provider/extension contracts and connections. No nonfunctional integration controls were added. |
| Cross-board movement | Move existing cards/lists between boards | Existing task project membership is immutable, with same-project dependencies/parents. Requires a deliberate relationship/membership/label migration contract. Cross-board card copy is supported by the action. |
| View depth | Calendar week view; Timeline member/label grouping and lane reassignment; historical/customizable dashboards | Additional UI/domain work. Current Timeline is grouped by list; Dashboard uses current counts and does not invent historical data. |
| Search/filter depth | Multiple simultaneous label/member selections, quoted-phrase search and activity filtering | Current selectors support one label/member, completion, date and keyword matching. |
| Rich content | Full rich-text editor, mentions, reactions, editable comments, checklist conversion/assignment/dates, attachment/cover previews | Additional UI/model work. Existing comments remain append-only intentionally. |
| Automation depth | Rich conditions, schedule triggers, external effects, durable retries and run management | Current rules are synchronous, bounded and transactional. External effects require event/workflow adapters and idempotent providers. |
| Product completeness | Board search beyond 100 picker entries, large-board streaming, light-theme visual parity, touch-native drag, broad screen-reader audit | Further implementation and verification. Touch users can use menus; HTML drag itself is browser-dependent. |

## Verification commands and observed results

Run with Node 24 and the repository's pinned pnpm:

```sh
pnpm --filter './apps/kanban' typecheck
pnpm --filter './apps/kanban' test
pnpm --filter './apps/kanban' test:browser
pnpm --filter './apps/kanban' test:gateway
pnpm check
```

Observed results:

- Kanban typecheck and build: passed.
- Kanban integration/runtime tests: **35 passed** across 7 files.
- Browser regression suite: **8 passed** across 2 files (6 Kanban journeys and
  2 existing CRM journeys). Includes Timeline range resizing and persisted
  preferences after reopening.
- Authenticated shared-gateway integration: **1 passed**, including both new
  resource URIs, board creation and persisted card movement.
- `git diff --check`: passed.
- Root `pnpm check`: blocked by the existing Trello sibling errors below. Browser
and host tests require loopback/browser permissions in a restricted sandbox.

Root `pnpm check` was attempted. The existing sibling `apps/trello` fails
TypeScript inference in `src/plugin.ts` and has a browser import of a missing
`src/presentation.js` module. Installing its cached dependencies exposed these
pre-existing issues. A temporary type annotation proved the subsequent missing
module failure; that unrelated source edit was reverted. No sibling application
code is changed by this implementation.

## Preview and rollout

`pnpm --filter './apps/kanban' preview:browser` starts a loopback-only disposable
MCP Apps host with a synthetic project. It never opens the user's SQLite file.

The existing running gateway is not automatically restarted, because it also
hosts CRM and restarting rotates its credentials. To use the redesigned widget
with persisted data, stop the old gateway cleanly, back up its SQLite file, restart
with the normal `pnpm dev:gateway` command, reconnect the MCP client, and reopen
`getBoard` or `getWorkspace`. Old v1 resource URIs are intentionally not reused.
