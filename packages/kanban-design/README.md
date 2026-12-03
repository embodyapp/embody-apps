# Shared Embody workspace components

Kanban and CRM bundle `@embody-apps/kanban-design/theme.css` into their
integrity-checked MCP Apps resources, after `brandCss` from
`@embody-apps/codex-theme`. CRM adds its composition in `apps/crm/src/crm.css`.

Change `packages/codex-theme/brand.css` for brand colors, fonts and identity.
Change this package's `theme.css` for workspace controls, boards, lists, cards,
dialogs, keyboard focus and responsive rules. Board background choices retain
distinct pastel colors from the Embody palette. The original Kanban stylesheet
points here. Everything is bundled locally; no external requests are required.
