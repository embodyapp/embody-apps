import { brandCss } from './brand.js';
export { brandCss } from './brand.js';

/** An app-owned presentation plugin for Embody's standard web renderer. */
const css = `${brandCss}

:root {
  --codex-background: var(--bg-canvas);
  --codex-surface: var(--bg-card);
  --codex-hover: var(--bg-canvas-subtle);
  --codex-text: var(--text-main);
  --codex-muted: var(--text-light);
  --codex-border: var(--stroke-subtle);
  --codex-focus: var(--color-deep-purple);
}
html { margin: 0; padding: 0; }
body {
  margin: 0;
  background: var(--codex-background);
  color: var(--codex-text);
  font: 400 13px/1.55 var(--font-body);
  -webkit-font-smoothing: antialiased;
}
.genui-view::before {
  content: "embody.";
  display: block;
  font: 700 22px/1 var(--font-display);
  letter-spacing: -1px;
  color: var(--text-main);
  padding: 12px 0 18px;
  margin-bottom: 18px;
  border-bottom: 1px solid var(--stroke-subtle);
}
html body .genui-view {
  color-scheme: light;
  font: inherit;
  color: var(--codex-text);
  background: var(--codex-background);
  padding: 16px;
  overflow-wrap: anywhere;
}
.genui-view :is(h1,h2,h3,h4,h5,h6) {
  color: var(--codex-text);
  font-family: var(--font-display);
  line-height: 1.4;
  letter-spacing: -.015em;
  font-weight: 600;
}
.genui-view h1 { margin: 0 0 6px; font-size: 19px; }
.genui-view > section > p { color: var(--codex-muted); margin: 0 0 24px; font-size: 12px; }
html body .genui-view .genui-columns {
  display: grid;
  grid-template-columns: repeat(4, minmax(240px, 1fr));
  gap: 12px;
  align-items: stretch;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding: 6px 6px 12px;
  scrollbar-width: thin;
}
.genui-columns > section { min-height: 220px; padding-bottom: 48px; }
.genui-columns > section > h2 {
  font-size: 12px;
  font-weight: 500;
  color: var(--codex-muted);
  margin: 0 0 12px;
  letter-spacing: 0;
}
.genui-columns > section > section {
  background: var(--codex-surface);
  border: 1px solid var(--codex-border);
  border-radius: 12px;
  padding: 12px;
  margin-bottom: 12px;
}
.genui-columns > section > section > h3 { margin: 0 0 8px; font-size: 14px; font-weight: 500; }
.genui-view details { font-size: 12px; }
.genui-view summary { cursor: pointer; color: var(--codex-muted); padding: 4px 0; }
.genui-view summary:focus-visible, .genui-columns:focus-visible { outline: 2px solid var(--codex-focus); outline-offset: 2px; }
.genui-view dl { margin: 12px 0 0; font-size: 12px; }
.genui-view dt { color: var(--codex-muted); margin-bottom: 3px; font-size: 11px; }
.genui-view dd { margin: 0; color: var(--codex-text); overflow-wrap: anywhere; }
.genui-view section section p { color: var(--codex-muted); font-size: 12px; margin: 12px 0; }
.genui-view ul { margin: 0; padding-left: 18px; }
.genui-view li + li { margin-top: 12px; }
html body .genui-view .genui-stack,
html body .genui-view form { gap: 12px; }
html body .genui-view label { gap: 6px; color: var(--codex-muted); }
html body .genui-view :is(input,select,textarea) {
  font: inherit;
  color: var(--codex-text);
  background: var(--codex-surface);
  border: 1px solid var(--codex-border);
  border-radius: 8px;
  padding: 9px 12px;
  min-height: 36px;
}
html body .genui-view button {
  font: 600 12px/1.4 var(--font-body);
  color: var(--codex-text);
  background: var(--color-sun-yellow);
  border: 1px solid var(--stroke-main);
  box-shadow: var(--shadow-hard-sm);
  border-radius: 8px;
  padding: 8px 12px;
  margin: 4px 6px 4px 0;
  min-height: 34px;
  cursor: pointer;
}
html body .genui-view button:hover:not(:disabled) { background: #ffc665; }
html body .genui-view button:disabled { opacity: .5; cursor: default; }
html body :is(button,input,select,textarea):focus-visible {
  outline: 2px solid var(--codex-focus);
  outline-offset: 3px;
}
html body .genui-view .genui-badge {
  display: inline-block;
  border: 1px solid var(--codex-border);
  border-radius: 6px;
  padding: 2px 7px;
  background: var(--codex-hover);
  color: var(--codex-muted);
  font-size: 11px;
}
.genui-view > section > .genui-columns + div { margin-top: 12px; }
body > button {
  margin: 8px 16px;
  min-height: 44px;
  padding: 10px 14px;
  font: 500 12px/1.4 var(--font-body);
  color: var(--text-main);
  background: var(--bg-card);
  border: 1px solid var(--stroke-subtle);
  border-radius: var(--radius-sm);
  cursor: pointer;
}
body > button:hover:not(:disabled) { background: var(--bg-canvas-subtle); }
body > :is(p[role="status"],#connection) { margin: 12px 24px; color: var(--codex-muted); font-size: 12px; }
.genui-view [role="status"]:empty { display: none; }
.genui-view [hidden] { display: none !important; }
.genui-view form { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--codex-border); }
html body .genui-view form { grid-template-columns: minmax(0,1fr) auto; align-items: end; gap: 8px; }
.genui-view form > label:has(input) { grid-column: 1 / -1; grid-row: 2; }
html body .genui-view form > button { margin: 0; min-height: 36px; padding-inline: 8px; }
html body .genui-view form > label > select { padding-inline: 8px; }
.genui-view form[inert] { opacity: .55; }
.genui-view [data-board-card] { cursor: grab; }
.genui-view [data-board-card] :is(input,select,button) { cursor: auto; }
.genui-view .board-dragging { opacity: .45; cursor: grabbing; }
.genui-view .board-drop-target { outline: 2px solid var(--codex-focus); outline-offset: 5px; border-radius: 12px; }
#board-interaction-hint { margin: 16px 24px 0; color: var(--codex-muted); font-size: 12px; }
.genui-view #board-interaction-hint { margin: 0 0 16px; }
@media(max-width: 480px) {
  html body .genui-view { padding: 12px; }
  html body .genui-view .genui-columns { grid-template-columns: repeat(4, minmax(220px,1fr)); }
  body > button { margin-left: 16px; }
  body > :is(p[role="status"],#connection) { margin-inline: 16px; }
}
@media(pointer: coarse) { html body .genui-view button { min-height: 44px; } }
@media(forced-colors: active) {
  .genui-columns > section > section { border-color: CanvasText; }
  html body :is(button,input,select,textarea):focus-visible { outline-color: Highlight; }
}
`;

const marker = '<style data-genui-theme="embodyTheme">';

/** Styles immutable app HTML before GenUI computes resource integrity. No runtime hooks or permissions. */
function apply<T extends { readonly text: string }>(resource: T): T {
  if (resource.text.includes(marker)) return resource;
  if (!/<\/head\s*>/i.test(resource.text)) throw new Error('embodyTheme requires a complete HTML resource with a head element.');
  return { ...resource, text: resource.text.replace(/<\/head\s*>/i, () => `${marker}${css}</style></head>`) };
}

/** Embody styling, bundled locally with no network requests. */
export const embodyTheme = Object.freeze({
  id: 'embodyTheme', name: 'Embody', version: '0.2.0', css, apply,
});
/** Compatibility alias for existing consumers. */
export const codexTheme = embodyTheme;
export default embodyTheme;
