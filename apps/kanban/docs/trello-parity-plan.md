# Trello UI and behavior parity plan

Date: 2026-10-29. Status: implementation in progress. The core board, rich cards, alternate views and basic automation are implemented; see [current coverage](trello-parity-progress.md) for verified scope and outstanding work.

## Goal and scope

Make `apps/kanban` behave and look as close as practical to the referenced Trello board: https://trello.com/b/0qwnOTJy/project-management. Reproduce UI components, navigation, object semantics, interactions, and persisted workflows. Do not import its tickets, wording, people, or project data. Use synthetic fixtures for development and verification.

This plan supersedes the original plan's UI-related non-goals. Keep existing task history, dependencies, organization isolation, and authenticated Embody access. Work in the Kanban app; `apps/trello` is a separate API-backed integration, not the implementation target.

## Review evidence and limits

- Inspected the live reference in the existing Chrome tab: board structure and controls, list/card previews, Inbox split panel, bottom navigation, and an opened card with description, checklist, completion control, list picker, card action buttons, and separate comments/activity pane.
- The reference currently uses a dark theme, purple-to-pink board background, rounded dark lists, compact gray cards, colored label strips, cover images, metadata badges, and horizontally scrolling lists. It has arbitrary list names, including resource/question lists that are not workflow statuses.
- The live card route changes when opening a card. Its detail layout exposes a resizable comments/activity pane and toggles for activity, Power-ups, and Automations.
- Reviewed Kanban schemas, tracker actions/hooks, GenUI composition/bindings, drag implementation, shared theme, build, tests, gateway fixture, and installed GenUI declarations. A connected read also confirmed the current page-based board contract.
- Secondary menus, actual reference drag behavior, paid views, sharing, and automation execution have not been exhaustively exercised. Their requirements below are parity targets informed by official Trello documentation, not claims of completed live verification. Further reference inspection belongs in the relevant implementation phase. No reference records were intentionally changed.
- The existing app was reviewed through source and connected reads; its rendered embedded UI has not been visually verified in this review.

Official references:

- [Move cards or lists](https://support.atlassian.com/trello/docs/moving-cards-or-lists/)
- [Copy cards, lists, or boards](https://support.atlassian.com/trello/docs/copying-cards-lists-or-boards/)
- [Board filtering](https://support.atlassian.com/trello/docs/filtering-for-cards-on-a-board/)
- [Board and workspace views](https://trello.com/en/guide/activate-views)

## Current app and main gaps

| Area | Current implementation | Required change |
| --- | --- | --- |
| Board | Project filter over a global task page; 20 tasks by default, maximum 50 | A selected board with ordered lists, complete counts and independent loading per list |
| Column | Four hard-coded status groups | Persisted, named, ordered lists; create, rename, collapse, reorder, copy, move, archive |
| Card front | Title, expandable technical fields, status select/save | Compact clickable preview with labels, cover, completion, dates, checklist progress, comments, attachments, avatars |
| Card detail | Inline details only | Dedicated detail dialog with editors, action popovers, checklists, attachments, comments and activity |
| Drag | HTML drag changes status after confirmation | Precise placement within/across lists, list reorder, touch/keyboard equivalents, preview and rollback |
| Editing | UI exposes reads and status changes only | Inline creation, title/description editing, full card/list/board workflows |
| Completion | `done` status | Completion independent of list membership and archive state |
| Collaboration | Attributed append-only comments through tools | Membership, assignment, activity, watch/notifications, UI comment flow |
| Other views | None | Table, Calendar, Timeline, Dashboard, Map; shared cards and filters |
| Presentation | Shared neutral Codex theme and basic GenUI nodes | App-specific Trello-style components and responsive shell |
| Concurrency | Expected-status check only | Tested transactional revision/order contracts for every reorder and move |

Existing strengths to retain: server-side relationship validation, informational blockers/subtasks, caller-derived authorship, cancellation history, tenant scoping, static integrity-checked resource, typed action boundary, browser/gateway test fixtures.

## Object semantics

### Board

A board owns ordered lists, labels, memberships, presentation settings, and cards. Initially map one existing project to one board without changing its ID. The workspace/board switcher is a navigation layer; never infer authorization from the selected board. Keep an explicit all-projects overview separate from an editable board.

Board settings include title, description, background, starred state per user, view preferences, and archive/closed state. Sharing and visibility must correspond to real authorization rules.

### List (column)

A list is an ordered container inside a board, not a fixed enum or automatic completion rule. It has an ID, board ID, editable name, stable order, archive state, optional color and collapsed presentation. Lists can represent workflow stages or categories such as resources/questions. Empty lists remain visible and accept cards. Renaming a list must not rewrite card identity or completion.

List actions: add card, rename, collapse/expand, reorder, copy, move, sort cards, move all cards, archive all cards, archive list, and restore. Define whether collapsed state is personal; default to per-user presentation. Bulk operations must be atomic or explicitly report resumable progress.

### Card

A card is a stable work object owned by one board and one list at a particular position. Moving it changes placement; it preserves its ID, description, discussion, checklists, labels, attachments, and other content. Completing it toggles completion; archiving removes it from active views while keeping it recoverable. These are independent operations.

Card fields/relations: title, rich description, completion flag, start/due dates, members, board labels, cover, attachment references, ordered checklists/items, location, watch subscriptions, activity, and template state. Retain definition of done, blockers, subtasks, and cancellation history in an additional task-specific section. Do not turn every checklist item into a task or show raw IDs as the main interface.

Creation should require a title and destination list. Make definition of done optional for ordinary new cards while retaining every existing value; represent stricter agent-work requirements as explicit task policy rather than silently populating fake criteria.

Card flows: open/close, edit, complete/reopen, move, copy, archive/restore, create from template, copy link, watch/unwatch, assign members, apply labels, edit dates, manage checklists/attachments, discuss, and inspect activity. Permanent deletion remains a separate policy decision; do not discard existing audit records to imitate a menu.

### Drag contract

1. Pointer-down on a card body prepares a drag; clicking opens detail. Controls and text editors do not initiate dragging. Touch uses an intentional activation gesture without preventing normal scrolling.
2. Activation shows a lifted preview and a placeholder. Other cards shift to reveal the exact insertion point. The original stable ID travels with the operation.
3. Drag within a list changes order. Drag across lists changes list and order. Empty lists accept a drop. Dragging a list header reorders the whole list with its cards.
4. Scroll the board horizontally near its edges and a long list vertically near its edges. Handle cancellation, leaving the board, pointer loss, and Escape without a mutation.
5. Drop updates the UI optimistically and dispatches one authenticated placement action with expected revisions and relative placement anchors. Persist the move atomically, record attributed activity, and reconcile the authoritative order.
6. Reject stale/unauthorized destinations and invalid anchors. On a definitive failure roll back and explain the error; on an uncertain result reread before retrying. Avoid duplicate mutations. Preserve board filters, scroll, open card, and unrelated drafts.
7. Offer a Move popover with board/list/position and keyboard reorder controls. Announce pickup, target position, success, and failure. Never make drag the only route.
8. Moving into a list named Done does not complete a card unless an explicit automation is configured. Cancellation remains an explicit task action with a reason, not a side effect of dropping into a named list.
9. Multi-select drag/copy/move is a later extension of the same placement contract. Cross-board moves need explicit policies for membership, labels, dependencies and activity; do not merely replace an immutable project ID.

## UI and feature inventory

| Surface | Components and flows | Delivery |
| --- | --- | --- |
| Shell | Board title, view picker, member avatars, filter, star, visibility/share, board menu, background, board switcher | Core shell first; membership controls when backed by authorization |
| Board | Horizontal fixed-width lists, independent vertical scrolling, counts, collapse, list menus, add-list composer | Core |
| Card front | Compact title, completion hover control, label strips/text toggle, image/color cover, metadata badges, member avatars, quick edit | Core, with metadata added alongside its backend |
| Creation | Inline add-card composer, Enter/save, Escape/cancel, repeat entry, add-list composer, multiline-paste choice, templates | Core creation; templates and paste after CRUD |
| Card detail | Dialog/deep link, editable title, list picker, completion, Add to card, labels/dates/members/checklists, description editor, cover, action menu | Core detail then content features |
| Discussion | Comment composer, server-attributed identity, chronological history, comments-only/activity toggle, paginated activity pane | Core comments then broader activity/watch |
| Labels | Board-level create/edit/delete, color/name, multi-apply, accessible color/text presentation | Metadata |
| Dates | Start/due picker, clear/save, overdue/due-soon/completed badges, timezone handling | Metadata |
| Checklists | Multiple named checklists, ordered items, completion/progress, hide completed, copy, convert item to card | Metadata; advanced item dates/assignment later |
| Attachments | Links and files, previews, rename/remove, cover selection, download | Link attachments first; files require storage/service work |
| Search/filter | Keyword, members, labels, completion, due date and activity; any/exact match; visible counts and clear filters | After indexed metadata; apply consistently across views |
| Card/list operations | Copy, move, sort, archive/restore, list bulk operations, multi-select, templates | Following core placement and archive |
| Board menu | About, activity, background, labels, archived cards/lists, settings, copy/close/reopen board | Incremental with functioning actions |
| Table | Shared cards with inline title/list/member/label/date editing, filter and sort | First alternate view |
| Calendar | Month/week navigation, today, date badges, unscheduled cards, date-changing drag | Alternate views |
| Timeline | Date ranges, zoom, grouping, unscheduled drawer, range resize, drag dates/lanes | Alternate views after date contract |
| Dashboard | Actual counts by list/member/label/date and completion; historical charts backed by events | Alternate views after activity data |
| Map | Card locations, map markers, open card from marker | Requires map provider and location model |
| Inbox | Private capture list, add card, move captured cards to boards, show/hide/resizable split panel | Extended shell; own private access rules |
| Planner | Personal schedule, unscheduled cards, calendar connection and time blocking | Extended shell; external calendar integration dependency |
| Collaboration | Board roles, membership/assignment, watch, in-app notifications, concurrent change refresh | Membership before share; notification delivery later |
| Automation | Rule editor, triggers/conditions/actions, execution log, idempotent rules such as list move → complete | Separate domain after stable events/actions |
| Power-ups | Real integration configuration and extension points | Later; no decorative nonfunctional buttons |
| Shortcuts | Escape, card navigation/open, quick edit, add, filter, clear filters, own cards, shortcut help | Add with each corresponding flow; ignore while typing |

All listed surfaces remain in the overall scope. Calendar connections, file storage, map tiles, invitations/email, Power-ups and automation are service work in addition to UI work. They must not be described as complete merely because a button or static view exists. Trello account/billing/trial promotions are not part of the Kanban product's required behavior.

## Embody architecture and migration

- Keep one tracker domain for board/list/card operations. Add checklist, label, attachment, activity and membership entities as the domain requires; isolate automation and external-service adapters when implemented.
- Proposed conceptual records: project/board, list, task/card, board label, card-label relation, board member, card member, checklist, checklist item, attachment, activity, watch subscription and personal board preferences. Reuse existing comments. Final names and schemas must follow installed Embody contracts.
- Add typed placement, bulk, copy, archive and content actions. Use lifecycle hooks to protect invariants on generated CRUD paths too. Validate board/list/card relationships, archived destinations, membership, and revisions server-side.
- Preserve existing task IDs, project IDs, relationships, comments and cancellation rationale. Migration creates ordered default lists for the existing four statuses and assigns each task deterministically. Arbitrary new lists have no implicit status meaning. Maintain a documented legacy status compatibility contract while existing agent clients transition; never infer semantics from editable list names. Initially keep cross-board task movement unavailable until immutable-project/dependency policy is explicitly implemented.
- Migration must be versioned, repeatable and verified on a disposable backup copy. Test rollback/restore and restart before applying to the user's database. This review does not mutate the database.
- Current whole-page pagination cannot support honest board counts, stable reordering, or complete filtering. Introduce board/list reads with stable order and bounded per-list cursors, separate summary counts, card detail reads, and query semantics shared by every view. Do not silently treat a loaded subset as the entire board.
- Confirm storage support for compare-and-swap/version checks and transaction serialization before promising concurrency. A read/check/write pattern alone is insufficient under unsupported isolation. Test conflicting placement requests, not only isolated success.
- Use app-owned UI styles; avoid rewriting the shared Codex theme and affecting CRM. Build reusable board, list, card preview, dialog, menu/popover, editor, avatar, badge, date picker and checklist components.
- Installed `GenUiNode` supports basic sections/forms/columns; it has no first-class dialog, popover, rich editor, avatar, cover or sortable abstraction. `defineView` supports `kind: 'custom'`, static resources, and callable target allowlists. First build a disposable proof of concept using the installed MCP Apps bridge and a custom app-owned resource, checking host compatibility, authenticated calls, reconciliation and text fallback. Select this route if verified; otherwise make the smallest explicit framework extension needed. Do not keep expanding selectors against generated section markup into a complete application framework.
- Retain integrity/CSP protections, no embedded credentials, tenant data supplied separately from static resources, and loopback-only development tools. Version resource URIs and update the callable target list with actual features.

## Implementation sequence and acceptance gates

### 1. UI/runtime proof and parity specification

Capture reference states for board, card, menus, editors and view switcher without editing its data. Render the current Kanban widget in its real host and record the baseline. Prove custom-resource compatibility and choose the presentation architecture. Fix a component/token inventory and reference screenshots at desktop and narrow widths.

Exit: a real embedded shell opens a card, calls an authenticated read/mutation on disposable data, handles rejection, and remains usable with keyboard and touch controls. No unverified framework APIs.

### 2. Persisted lists, placement and migration

Implement list records, order/revision contract, board reads, title-only card creation policy, compatibility mapping, migration and server-side tests.

Exit: list/card order survives reload and restart; same-list and cross-list moves persist; empty-list creation/drop works; conflicting requests cannot corrupt order or lose cards; existing tasks/history survive a repeat migration and restore.

### 3. Trello-style board and core flows

Deliver background/header, scrolling lists, compact cards, inline composers, list menus, card dialog, quick edit, list/card drag, Move alternative, completion, archive/restore and error handling.

Exit: create list → add cards → reorder → move across lists → open/edit → complete → archive → restore works with pointer and keyboard. Desktop and narrow layouts match the reference's component hierarchy, spacing and interaction states. No permanent status form on every card.

### 4. Rich cards and collaboration foundations

Add labels, members/roles, dates, covers, checklists, attachments, comments/activity and board menu/settings. Preserve existing task-specific information in the detail view. Add copy/templates/bulk operations, filtering and shortcuts.

Exit: saved content appears correctly on card fronts and in detail after refresh; authorship cannot be spoofed; access rules apply through all interfaces; filters use full-board semantics; date and checklist edits persist.

### 5. Alternate views

Implement Table, then Calendar, Timeline, Dashboard and Map. Keep card identity, editors and filters shared. Date changes in one view appear in others; historical charts use recorded events. Map delivery includes its real provider integration.

Exit: each view supports its actual data interactions rather than a static mock. Switching views preserves board context and filters, and opening a card consistently reaches the same object.

### 6. Extended shell and services

Add board switcher, private Inbox split pane, Planner, watch/notifications, real sharing/invitation flows, automation builder/execution, and Power-up integrations. Deliver each service with a working backend and explicit configuration/error states.

Exit: private capture is actually private; sharing enforces membership; schedule changes persist through the chosen calendar integration; rules run once per intended event with visible failure/retry history.

### 7. Final visual and behavioral audit

Compare against the captured reference state by state: default, hover, focus, editing, menu open, dialog open, drag preview, loading, empty, filtered, archived, error and narrow layout. Close remaining parity gaps and update user documentation and feature coverage.

Exit: documented coverage of every inventory item, explicit remaining service/host limits, passing checks and persisted end-to-end journeys. Early phases are usable milestones, not a claim of full Trello parity.

## Validation

- Use `@embody/testing` for invariants, access, generated CRUD bypass attempts, revisions, ordering, transactional rollback, history, bulk actions and migration idempotence. Retain existing relationship/cancellation regressions.
- Extend existing opaque-iframe browser fixtures through the official Apps bridge. Cover creation/editing, same-list reorder, cross-list drop, list reorder, edge scrolling in both axes, empty destinations, completion independent of placement, archive/restore, stale/rejected/uncertain operations, drafts, filters, dialog focus and keyboard/touch alternatives.
- Test more cards than a read page, long lists/titles, missing images, empty boards, filtered insertion, archived lists, multiple actors and view switching. Never hide missing records behind apparently complete counts.
- Verify desktop and embedded widths including 360px and 680px, host light/dark context, reduced motion, focus restoration, readable contrast and screen-reader announcements. Compare screenshots using synthetic data with similar density rather than copied tickets.
- Run targeted package typecheck/test/build during delivery; run `pnpm check` and Kanban browser regressions at integration gates. Browser screenshots and state read-back are required evidence for UI changes; passing typechecks alone do not prove parity.
- Keep a feature-to-test/visual-evidence matrix and distinguish implemented, verified, blocked by service/host, and remaining work.
