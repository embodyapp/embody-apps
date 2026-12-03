# Embody theme

Shared brand primitives and standard GenUI styling, based on [tryembody.com](https://tryembody.com).
The package keeps its existing workspace name for compatibility; new consumers use `embodyTheme`.

```ts
import { embodyTheme, brandCss } from '@embody-apps/codex-theme';

// Standard GenUI: apply before registering the immutable HTML resource.
const resource = embodyTheme.apply({ text: trustedBuiltHtml });
// Custom workspaces: inline brandCss before the component stylesheet at build time.
```

`brand.css` owns the cream/plum palette, yellow actions, pastel accents, typography
and wordmark primitives. `src/index.ts` adapts standard GenUI controls and cards.
Kanban and CRM share component styles in `@embody-apps/kanban-design`.

Outfit and Plus Jakarta Sans variable fonts (Latin subset) are bundled under the
SIL Open Font License; licenses are in `fonts/`. Other scripts use system fallbacks.
The server/build-time export embeds font data in the CSS. Resources must allow
`style-src 'unsafe-inline'` and `font-src data:`; no external font connection or
new application permissions are needed. Fonts and CSS are included before GenUI
computes resource integrity. Standard and custom interfaces consistently use the
light Embody palette, including inside dark hosts. Keyboard focus, reduced motion,
forced colors and narrow layouts remain supported.

The legacy `codexTheme` export is an alias of `embodyTheme`. No business actions,
plugins, framework internals or text/terminal fallbacks are changed by the theme.
