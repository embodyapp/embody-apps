# Design: Embody Admin

The locked system for the admin web app (`apps/admin/web`). Hallmark redesign, full depth, app scope.
Every page in this app shares it. Change it on purpose; the file is the rule.

```
Redesign  full · app scope · 5 screens (#/, #/apps/<id>, #/builder, #/chat, #/open/<id>)
Before    a neutral grey utility UI in Inter with a stock blue accent; reads as a generic dev
          console, not as Embody. Tracked-caps section heads (67), middle-dot meta strings (63),
          decorative status dots (63), literal colours in the chat chips (48).
Keeps     every route, link, form, field, id, handler, API call; the AppView / iframe bridge;
          the Embody brand (cream canvas, plum ink, sun yellow, Outfit + Plus Jakarta Sans)
Files     edit: web/index.html (fonts), web/src/styles.css, markup in web/src/main.tsx and
          web/src/pages/*.tsx · create: none · delete: none
```

## System

- Genre: modern-minimal, app screen. Theme: **brand** (Embody, from `packages/codex-theme/brand.css`).
- Direction: **the workshop, not the control room.** The admin is where a person makes and tends
  small apps, so it should feel like the apps it makes: the same cream paper, plum ink and sun-yellow
  action the Kanban and CRM views already wear, so an app opened inside the admin looks at home.
  Calm paper, dense tables, one yellow thing per screen.
- Signature: **the app ledger.** The library is one ruled list of apps, each row a name set in Outfit,
  a state pill and its figures (tools, views, credentials) in tabular columns. It replaces the card grid.
- Axes: light/geometric-sans/warm. Posture: restrained (yellow marks the one primary action, the
  user's own chat turns and the one-time token; nothing else).
- Modes: light + dark, following `prefers-color-scheme` (the page has no toggle and gets none).
- Motion: still. Colour steps on hover at `--dur-micro`, a 2px press on the primary, a spinner on a
  running tool step. No reveals, no page transitions.

## Tokens

`styles.css` opens with the Hallmark stamp, then one `:root` token block, then the dark block.
No colour or `font-family` literal appears below the token blocks. Brand hexes converted to OKLCH.

```css
:root {
  /* paper: brand cream, warm hue 75 */
  --color-paper:   oklch(98.1% 0.010 73);   /* #fdf8f2 --bg-canvas: page */
  --color-paper-2: oklch(95.5% 0.018 78);   /* #f7efe3 --bg-canvas-subtle: wells, side panes, forms */
  --color-paper-3: oklch(92.5% 0.024 76);   /* skeletons, chip fills, hover on wells */
  --color-card:    oklch(99.4% 0.006 85);   /* #fffdf9 --bg-card: ledger, table, chat pane, view frame */
  /* ink: brand plum, hue 314 */
  --color-ink:     oklch(23.3% 0.032 314);  /* #231928 --text-main          16.0:1 on paper */
  --color-ink-2:   oklch(35.9% 0.032 314);  /* #433849 --text-muted         10.5:1 */
  --color-muted:   oklch(46.1% 0.034 313);  /* #5f5366 --text-light          6.8:1; field edges */
  --color-rule:    oklch(90.1% 0.017 76);   /* #e5ddd2 --stroke-subtle: hairlines */
  --color-stroke:  oklch(27.0% 0.029 316);  /* #2c2230 --stroke-main: primary border, hard shadow */
  /* accent: sun yellow, with plum ink on it */
  --color-accent:      oklch(82.8% 0.147 76);   /* #fdb849  9.8:1 with ink */
  --color-accent-ink:  var(--color-ink);
  --color-accent-soft: oklch(94.5% 0.050 82);   /* user bubbles, token banner */
  --color-focus:       oklch(43.2% 0.064 301);  /* #56486e deep purple: 7.8:1 on paper, 4.8:1 on yellow */
  /* states (brand pastels as fills, darkened inks for text) */
  --color-ok:      oklch(42% 0.070 180);  --color-ok-soft:    oklch(93% 0.035 175);  /* palm teal / mint */
  --color-sleep:   oklch(42% 0.060 240);  --color-sleep-soft: oklch(93% 0.025 235);  /* sky */
  --color-warn:    oklch(45% 0.110 60);   --color-warn-soft:  oklch(93% 0.045 80);   /* sand/amber */
  --color-danger:  oklch(50% 0.150 32);   --color-danger-soft: oklch(94% 0.030 40);  /* terracotta */
  --color-danger-ink: oklch(98.1% 0.010 73);
  /* faces */
  --font-display: "Outfit", ui-sans-serif, system-ui, sans-serif;            /* heads, app names, wordmark */
  --font-body: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif;     /* everything else */
  --font-mono: "JetBrains Mono", ui-monospace, Menlo, monospace;              /* outlier: code only */
  /* shape */
  --radius-sm: 8px; --radius-md: 14px; --radius-pill: 999px;   /* brand radii; 22px unused */
  --rule-hair: 1px; --stroke-w: 1.5px;
  --shadow-hard: 2px 2px 0 var(--color-stroke);                /* the brand's hard shadow: primary only */
  --bar-h: 56px; --control-h: 36px; --control-h-s: 30px;
}
```

Spacing, type sizes, easings, durations and z levels are the Hallmark scaffold's, unchanged:
`--space-3xs 2 · 2xs 4 · xs 8 · sm 12 · md 16 · lg 24 · xl 40 · 2xl 64 · 3xl 96`;
`--text-xs .75rem · sm .875rem · md 1rem · lg 1.2rem · xl 1.44rem · 2xl 1.728rem` (ratio 1.2);
`--ease-out cubic-bezier(.16,1,.3,1)`; `--dur-micro 120ms · short 220ms`. Every padding, margin and gap
is a `--space-*` token.

### Dark

Derived, never inverted. Hue never moves; the plum becomes the paper, the cream becomes the ink.
Elevation is lighter, not shadowed; the hard shadow turns into a 1.5px stroke offset in `--color-stroke`.

```css
@media (prefers-color-scheme: dark) {
  :root {
    color-scheme: dark;
    --color-paper:   oklch(17% 0.014 314);  --color-paper-2: oklch(20% 0.016 314);
    --color-paper-3: oklch(24% 0.018 314);  --color-card:    oklch(21.5% 0.016 314);
    --color-ink:     oklch(94% 0.012 76);   --color-ink-2:   oklch(84% 0.014 76);
    --color-muted:   oklch(70% 0.020 314);  --color-rule:    oklch(31% 0.020 314);
    --color-stroke:  oklch(10% 0.012 314);
    --color-accent:  oklch(84% 0.130 78);   --color-accent-ink: oklch(23.3% 0.032 314);
    --color-accent-soft: oklch(30% 0.045 70);
    --color-focus:   oklch(80% 0.070 300);
    --color-ok:    oklch(82% 0.080 175);  --color-ok-soft:    oklch(30% 0.040 180);
    --color-sleep: oklch(82% 0.060 235);  --color-sleep-soft: oklch(30% 0.040 240);
    --color-warn:  oklch(85% 0.100 80);   --color-warn-soft:  oklch(31% 0.045 70);
    --color-danger: oklch(78% 0.120 35);  --color-danger-soft: oklch(30% 0.060 32);
    --color-danger-ink: oklch(17% 0.014 314);
  }
}
```

Body weight stays 400 in dark (Plus Jakarta Sans has no 350 in the Google subset we load).
The apps' own views are always the light Embody palette (codex-theme README): in dark they read as
cream plates inside a `--color-rule` frame on plum paper, which is intended; the host never filters them.

## Type

- Outfit 600 for page heads and app names, 700 for the wordmark. Plus Jakarta Sans 400 body, 600 for
  labels, buttons and table names. Three weights in all (400, 600, 700). Mono only for code: tool
  names, app ids, scopes, the token, the exported config, the workspace id.
- Body `--text-sm` (14px) in tables, forms and bars; `--text-md` (16px, 1.6) in chat messages and
  assistant prose (measure 65ch). Heads: page `h1` `--text-2xl` Outfit 600, tracking -0.02em;
  section `h2` `--text-lg` Outfit 600, sentence case, ink (replaces the tracked-caps grey head);
  bar titles `--text-md` Outfit 600.
- Labels, table heads and captions: body face, `--text-xs`/`--text-sm`, `--color-muted`, sentence
  case, untracked. `tabular-nums` on every figure and date. `text-transform: capitalize` on app
  names stays (the catalog stores lower-case names like `kanban`).
- `index.html` loads Outfit (600, 700), Plus Jakarta Sans (400, 600) and JetBrains Mono (400) from
  Google Fonts with `display=swap`, replacing Inter. The bundled woff2 files in codex-theme are for
  MCP resources and stay there.

## Shell

- **Top bar**, 56px, `--color-card` with a hairline under it; three destinations, so no sidebar.
  Left: the Embody lockup (the yellow tilted `e` tile with a 1.5px plum stroke and the `embody.`
  wordmark with its terracotta period, the brand's own `.embody-mark` recipe) then a hairline and
  "Admin" in Outfit 500. Middle-left: the nav as text tabs (Chat, Apps, Builder, order unchanged):
  `--color-muted`, the current one ink on a `--color-paper-2` pill. Right: the workspace id in mono
  `--text-xs` muted, or "not connected" in `--color-warn`. Links never take the yellow.
- **Page container** for Library and App page: `max-width: 1080px`, centred, gutters `--space-lg`
  (`--space-md` under 40rem), top padding `--space-xl`.
- **Workspace pages** (Builder, Chat) fill the height below the bar; their bars are 56px with a
  hairline, matching the top bar's rhythm.
- Under 60rem the nav stays one line (three short words); the lockup drops the wordmark under 40rem
  as the brand CSS does.

## Pages

### Library (`#/`)

- Head row: `h1` "Apps", then the count ("3 apps") muted beside it, then the primary **New app**
  (yellow, the screen's one primary) at the right.
- **The ledger** below, `--space-lg` under the head: one `--color-card` block, `--radius-md`,
  1px `--color-rule` border, rows split by hairlines. Each row is the existing `<a class="app">` link
  (whole row clickable), laid out on a grid:
  `minmax(0, 2.2fr) 7.5rem repeat(3, 6rem) 1.5rem` = name block · state pill · tools · views ·
  credentials · chevron.
  - Name block: app title in Outfit 600 `--text-lg`, capitalised; under it the package name and
    version in mono `--text-xs` muted, as two spans with a gap (no middle dot).
  - Figures: the number in `--text-md` 600 tabular, the unit under it in `--text-xs` muted
    ("tools", "views", "credentials", with the existing singular/"no views" wording kept).
  - Chevron: an inline SVG, `aria-hidden`, muted, moving 2px right on row hover.
  - Hover: row background `--color-paper-2` at `--dur-micro`. Focus: inset 2px focus ring.
- Last row: **Build a new app** as a quiet row (plus icon SVG + text in ink-2), same height, hover
  like the others. It stays a link to `#/builder`.
- Under 48rem each row restacks: name block and pill on one line, the three figures as a row of
  "52 tools", "2 views", "1 credential" below; chevron hidden.
- States: **loading** is three skeleton rows in the ledger's shape (`--color-paper-3` bars, a slow
  opacity pulse that stops under reduced motion), with a visually hidden "Loading apps" for screen
  readers. **Error** is the error panel (below) with the existing message. **Empty** cannot happen
  (admin is always listed); not built.

### App page (`#/apps/<id>`)

- Back link "Apps" with a chevron-left SVG and a gap (no glued arrow), muted, `--text-sm`.
- **Head**: `h1` title (Outfit 600 `--text-2xl`) with the state pill beside it; under it the package
  name and version in mono muted. Actions at the right, top-aligned: **Go to app** as the primary
  (yellow, with an open-in-new-tab icon; its disabled state keeps the `title` reason) and
  **Disable/Enable** as a secondary. On the admin app (no Go to app) Disable is the only button.
- **Disabled note**: a `--color-warn-soft` well with `--color-warn` text under the head when the app
  is disabled. Errors use the error panel.
- **Section "Who can call this app"**: `h2` sentence case with **New credential** (secondary) at the
  right. `--space-2xl` between sections; `--space-md` from a head to its content.
  - **Issue form**: a `--color-paper-2` well, `--radius-md`, no border, padding `--space-lg`. Fields on
    a grid `repeat(auto-fit, minmax(11rem, 1fr))`; each `<label>` stacks its caption (`--text-xs`
    600 ink-2) over the control. **Create credential** (primary, yellow) ends the grid, aligned to
    the field baseline. The form's ids, names, pattern and options are unchanged.
  - **One-time token banner**: the one moment you must act on. `--color-accent-soft` fill, 1.5px
    `--color-stroke` border, `--radius-md`, the hard shadow, padding `--space-md --space-lg`. Line 1:
    a key icon SVG and "New credential for **name**. Copy it now, it won't be shown again." Line 2:
    the token in a mono field (`--color-card`, hairline, `--radius-sm`, wraps anywhere) with **Copy**
    (primary inside the banner; shows "Copied") and **Done** (quiet) beside it. Under 40rem the
    buttons drop below the token.
  - **Credential table** (`--color-card` block with hairline border and `--radius-md`, so it matches
    the ledger): heads `--text-xs` muted sentence case, rows 48px, horizontal hairlines only. Name
    600 ink; Type and Role plain; Scopes mono `--text-xs` muted with the `title` kept; Expires
    tabular date. Right cell: "You" as a neutral pill on your own credential, **Revoke** as a quiet
    danger button (danger text, `--color-danger-soft` on hover). A revoked row: ink fades to
    `--color-muted` and Expires shows a neutral "Revoked" pill. Under 48rem each row restacks into
    a labelled block (name + action on line 1, the rest as small label/value pairs).
- **Section "Deployment"** (published apps only), before the credentials: `h2` with **Roll back to
  vN** (secondary, when there is an earlier release) and **Delete app** (quiet danger) at the right.
  A facts strip (`.facts`, a `--color-paper-2` well like the summary: Status as a pill, Runs on,
  Version, Service), the steps while publishing, then the releases table in the credential table's
  style (the live release as a Running pill, older ones faded with a neutral pill).
  **Delete confirmation** reuses the approval card (`.approve.confirm`): warning icon and what goes
  away, then "Type `name` to confirm" over a mono field, then **Delete app** (filled danger, enabled
  only when the name matches) and **Cancel**.
- **Section "Tools"**: `h2`, then the tool names as a ruled list in CSS columns (`columns: 15rem`)
  inside a `--color-paper-2` well, mono `--text-xs` ink-2, one per line, `title` tooltip kept.
  Reads as an index rather than a wall of chips.

### Builder (`#/builder`)

- Two panes, `minmax(22rem, 1fr) minmax(24rem, 1.15fr)`. Left: the conversation on `--color-card`
  with a hairline right edge. Right: the preview stage on `--color-paper-2`.
- Left bar: the draft name in Outfit 600 (or "New app"), **Start over** quiet at the right.
- Thread: messages per *Chat messages* below. Empty state: a short head "Describe the app you want"
  (Outfit 600 `--text-lg`), one muted line ("Name the records, the fields and the buttons."), then
  the three starters as full-width outline buttons (card fill, hairline, `--radius-md`, text left,
  hover border ink-2 and fill `--color-paper-2`). The starter strings are unchanged.
- **Draft summary**: replaces the middle-dot line with a small `<dl>` strip above the composer:
  Entity, Fields, View, Buttons, Sample rows as label/value pairs (`--text-xs` muted labels, values
  ink, Fields in mono). `--color-paper-2` well, `--radius-sm`.
- Composer: docked under a hairline, field + **Send** (primary) at `--control-h`, same height.
- Right bar: the Chat/Code **segmented control** (a `--color-paper-3` track, the on segment
  `--color-card` with a hairline and ink text), the "sample data, nothing deployed" note muted,
  then **Copy config** (secondary).
- Stage: a column `max-width: 460px` centred with `--space-xl` top padding, laid out like a Claude
  turn: user bubble, the tool-step chip (`readTool`), the assistant line, then the **GenUI view card**.
- **GenUI view card** (`.view`): `--color-card`, 1px `--color-rule` border, `--radius-md`, no shadow.
  Inside, through `.view .genui-view`: `--genui-muted: var(--color-muted)`,
  `--genui-line: var(--color-rule)`, body face; the date-group sub-heads become sentence-case
  `--text-xs` 600 muted (overriding GenUI's tracked caps); `.genui-item-title` Outfit 600;
  buttons `--radius-sm`, card fill, hairline; `button[data-variant=primary]` yellow with plum ink
  and the 1.5px stroke; `[data-variant=destructive]` danger text; `.genui-badge[data-tone]` mapped
  to the state tokens (success → ok, info → sleep, warning → warn, danger → danger), soft fill, no
  border. Focus ring `--color-focus`.
- Code tab: the config in mono `--text-xs`/1.6 on `--color-card` inside the stage with a hairline
  and `--radius-md`, scrolling within. "Loading…" while it fetches.
- Empty stage (no draft): one muted sentence top-left of the stage column, unchanged text. No drawn
  placeholder frame.
- Under 60rem the panes stack (conversation first, stage `min-height: 70dvh`).

- **Publish strip** (`.pubstrip`), under the right bar once a draft exists: a `--color-card` strip
  with a hairline under it. Before publishing: a muted line, the target `<select>` and **Publish**
  (secondary; Send stays the screen's one primary). While publishing: the steps as pills (Queued,
  Database, Service, Catalog, Live): done = ok on ok-soft, running = ink with the spinner and a
  `--color-muted` ring, failed = danger on danger-soft, waiting = muted on card. Live: **App page**
  (quiet) and **Go to app** (secondary, open-in-new icon) and **Publish changes**. Failures use the
  error panel. The right bar's note reads "sample data".

### Chat (`#/chat`)

- One centred column on `--color-paper`, no side borders: bar and composer at `max-width: 760px`.
  Bar: "Chat" (Outfit 600) and "every app in this workspace is connected" muted, **New chat** quiet.
- Thread column 760px; **inline app views break out to 960px** (centred, `min(960px, 100%)`), so a
  board has room while prose keeps its measure.
- Empty state: head "Ask across your apps" (Outfit 600 `--text-lg`), the existing helper line, the
  three starters (same component as the Builder's).
- Composer: a raised strip at the bottom (card fill, hairline top), field + **Send** primary.
- Loading: "Working…" muted with the spinner. Error: error panel.

### Full-page app (`#/open/<appId>`)

- A 48px bar on `--color-card` with a hairline: back link "Admin" (chevron SVG), a hairline divider,
  the app title in Outfit 600 capitalised. Nothing else; the app is the page.
- The iframe fills the rest edge to edge (`.appview.fill`, no border, no radius); its background
  while loading is `--color-paper-2`.
- Loading: "Opening kanban…" style muted text centred in the frame area (existing text: "Loading…").
  Error: the error panel centred, `max-width: 40rem`.

## Components

- **Buttons** (one height, `--control-h` 36px, hit area ≥ 44px through padding on touch; `--radius-sm`;
  body 600 `--text-sm`; `white-space: nowrap`; every one has hover, `:focus-visible`, `:active`,
  `:disabled`):
  - `.btn.pri`: `--color-accent` fill, `--color-accent-ink` text, 1.5px `--color-stroke` border,
    `--shadow-hard`. Hover: fill steps 4% darker. Active: `translate(2px, 2px)`, shadow none.
    One per screen (the token banner and the approval card count as their own).
  - `.btn` (secondary): `--color-card`, hairline `--color-rule`, ink. Hover: border `--color-muted`.
  - `.btn.ghost` (quiet): no border, `--color-ink-2`. Hover: `--color-paper-2` fill.
  - `.btn.dng`: danger text (quiet), hover `--color-danger-soft`. `.btn.dng` on the approval card's
    **Run it** is filled `--color-danger` with `--color-danger-ink`.
  - Disabled: opacity .55, `cursor: not-allowed`, the native attribute, no shadow.
- **Inputs and selects**: `--control-h`, `--color-card`, 1px `--color-muted` edge at 40% mix (3:1
  kept), `--radius-sm`, focus = inset `--color-focus` outline (border never changes width).
- **Focus**: `outline: 2px solid var(--color-focus); outline-offset: 2px`, instant, everywhere.
- **State pills** (`.dot` keeps its class names for the existing markup; the dot goes): `--radius-pill`,
  `--text-xs` 600, padding `--space-3xs --space-xs`, no leading dot. Running = ok on ok-soft,
  Sleeping = sleep on sleep-soft, Unavailable/Deleted = warn on warn-soft, Disabled = muted text on
  transparent with a 1px `--color-rule` ring.
- **Neutral pill** ("You", "Revoked"): `--color-paper-3` fill, ink-2.
- **Error panel**: `--color-danger-soft` fill, `--color-danger` text, `--radius-sm`, padding
  `--space-sm --space-md`. Text unchanged.
- **Chat messages**: user turns right-aligned, `--color-accent-soft` fill, ink, `--radius-md` with the
  bottom-right corner 4px, max 80%, padding `--space-sm --space-md`. Assistant turns left, no
  bubble, `--text-md`/1.6, measure 65ch; `.md` lists indent `--space-lg`, inline `code` in mono on
  `--color-paper-2` with `--radius-sm`.
- **Tool-step chips** (`.toolrun .call`, and the Builder's `.call`): `--radius-pill`, 1px
  `--color-rule`, `--color-card` fill, `--text-xs`. App name as a 600 body-face tag on
  `--color-paper-3`, the target in mono ink-2, the status word last: waiting muted, running ink with
  a 10px spinner (border-arc, 0.8s, `.keep-motion` off under reduced motion: static), done
  `--color-ok`, failed and skipped `--color-danger`. No literal colours.
- **Approval card** (`.approve`): `--color-card`, 1.5px `--color-danger` border, `--radius-md`,
  padding `--space-md --space-lg`. Line 1: a warning icon SVG and the existing question. Line 2: the
  input JSON in a mono `--color-paper-2` block. Actions: **Run it** (filled danger) and **Skip**
  (quiet). It is the only red-filled control in the product.
- **Inline app view frame** (`.appview`): `--radius-md`, 1px `--color-rule` border, background
  `--color-paper-2` while the view loads, `overflow: hidden`. The iframe's height logic, sandbox and
  bridge are untouched; only the box is styled.
- **Empty states**: a head in Outfit 600 `--text-lg`, one muted line, then the one action (the
  starters). Never an illustration.
- **Skeleton rows**: `--color-paper-3` blocks in the ledger's shape; opacity pulse 1.6s that stops
  under reduced motion.
- **Icons**: inline SVG, 16px, 1.5px stroke, `currentColor`, `aria-hidden="true"`: chevron-right,
  chevron-left, plus, open-in-new, key, warning. One hand-made set; no icon library added.

## Motion

Still. Colour and border steps at `--dur-micro` with `--ease-out`, listed properties only (never
`all`). The primary press is a `transform`. The row chevron nudge is a `transform`. The spinner and
skeleton pulse are the only loops; both stop under `prefers-reduced-motion: reduce`. Chat keeps its
existing smooth scroll-into-view.

## Kept and not built

- Kept: every `href`, route, `id` (`cred-*`, `builder-input`, `chat-input`), `name`, `pattern`,
  option value, `onClick`/`onSubmit`, `title`, the AppView component's logic, the Preview mount, the
  localStorage keys, all copy (only middle-dot strings are split into separate elements, words kept).
- Not built (no logic exists for them): an empty library, a theme toggle, a failed-iframe retry.

## Verification (Phase 2)

`npx tsc -p web/tsconfig.json && npx tsc -p tsconfig.json --noEmit && npx vitest run` in
`apps/admin`; sloplint `--scope app` against the dev server routes; screenshots light and dark of
Library, App page, Builder with a draft, Chat with an inline Kanban view, `#/open/app_kanban0001`;
the five flows in the task brief; no new console errors.
