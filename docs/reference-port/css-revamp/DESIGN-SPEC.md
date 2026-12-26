# PayFlow panel CSS revamp: design spec (source of truth for every agent)

Panel: `/home/anish.sawant@payflow.local/an1sshhh/vpay1/vpay1` (Angular 21, SCSS). Read its CLAUDE.md
rules; they still apply. Audience: payment-operations staff and merchants who read money,
statuses and IDs all day. The panel is a precise working tool, not a marketing page.

## Concept: "operations ledger"

A navy shell frames a white, high-legibility workspace. PayFlow Blue is reserved for action and
selection (primary buttons, links, the active nav item, focus, selected tab/row). Numbers and
IDs are the content: tabular figures, right-aligned amounts, monospace IDs. Everything else is
quiet.

The one signature element: the navy sidebar. The active item gets a 3px PayFlow Blue rail on its
left edge plus a lifted navy background (`--nav_item_active_background`), white text, bold. No
other place in the app gets decoration.

Anti-patterns to remove wherever you see them (they make the panel look templated):
- Every block chopped into identical bordered cards with shadows. Surfaces at rest have NO
  shadow. Shadows exist only on things that float: dropdowns, popovers, drawers, modals, toasts.
- ALL-CAPS labels or letter-spaced eyebrows. Use sentence case everywhere.
- Colons at the end of field labels ("From Date:" -> "From date").
- Title Case Buttons Or Labels -> sentence case ("Reset filters", "New settlement").
- Hyphenated or odd copy like "New-Settlement", "Search Popup", trailing "!" in UI copy.
- Several button styles competing for the same kind of action on one screen.

## Brand constraints (non-negotiable)

- Colours only from the CSS custom properties in `src/styles.scss`. Never hardcode a colour in a
  component (rgba overlays included: use a token).
- Never red/crimson/pink-red anywhere. Failed/error/destructive = amber warning tokens or navy.
- Arial only (`var(--font_family)`). Monospace only for IDs/codes/JSON (`var(--font_family_mono)`).
- White page background.

## Tokens

All EXISTING variable names in `styles.scss` stay (204 files use them); their values change and
new tokens are added. Foundation agent owns `src/styles.scss`, `src/styles/_variables.scss`,
`src/styles/_mixins.scss`. Nobody else edits those files; report needed tokens instead.

### Colour

| Token (existing name kept)            | New value | Role |
|---|---|---|
| --color_primary                        | #1A5FBE | action, selection, links |
| --color_primary_dark                   | #154C98 | primary hover |
| NEW --color_primary_pressed            | #113D7A | primary active |
| --color_light_background               | #F1F6FD | primary tint 50: hover rows, selected bg |
| --color_primary_soft                   | #E3EDFA | primary tint 100: selected, info bg |
| --color_primary_border                 | #C3D7F3 | primary tint 200: outline-button border, info border |
| --color_primary_navy                   | #0D1B2A | navy |
| --color_navy_soft                      | #16273A | navy 800 (sidebar hover) |
| --color_navy_muted                     | #22364D | navy 700 |
| --color_navy_border                    | #22364D | dividers on navy |
| --color_navy_text_muted                | #A9B8C9 | secondary text on navy (8.6:1) |
| NEW --nav_text                         | #C9D4E1 | sidebar item text (11.6:1) |
| NEW --nav_item_hover_background        | #16273A | |
| NEW --nav_item_active_background       | #1B3150 | active item lift |
| --color_accent_green / --color_success | #3CB371 | logo tick, success dot only (not text) |
| --color_success_dark                   | #1F7A4A | success text |
| --color_success_background             | #E9F6EF | |
| --color_success_border                 | #B9E2CB | |
| --color_warning                        | #B7791F | amber: icons, borders, dots |
| --color_warning_dark                   | #8A5A12 | amber text |
| NEW --color_warning_fill               | #9A6418 | warning/destructive BUTTON fill (white text 5.0:1) |
| NEW --color_warning_fill_hover         | #7E5113 | |
| --color_warning_background             | #FCF4E3 | |
| --color_warning_border                 | #EBD39E | |
| --color_neutral                        | #526075 | neutral chip text |
| --color_neutral_background             | #F4F6F9 | neutral 50 |
| --color_neutral_border                 | #DCE2EA | neutral 200 |
| NEW --neutral_25                       | #FAFBFD | |
| NEW --neutral_100                      | #EBEFF4 | |
| NEW --neutral_300                      | #C3CCD7 | |
| NEW --neutral_400                      | #97A3B2 | |
| --card_border_color                    | #DCE2EA | |
| --divider_color                        | #EBEFF4 | |
| --row_hover_background                 | #F7FAFE | |
| NEW --row_selected_background          | #EEF4FC | |
| --table_header_background              | #F4F6F9 | |
| --skeleton_base / _highlight           | #EBEFF4 / #F7F9FC | |
| --overlay_backdrop                     | rgba(13,27,42,0.48) | |
| NEW --overlay_spinner_backdrop         | rgba(255,255,255,0.72) | replaces pf-spinner's hardcoded rgba |
| NEW --spinner_track_inverse            | rgba(255,255,255,0.35) | |

Text: `--font_color_title` #0D1B2A, `--font_color_tertiary` #0D1B2A (strong text, values),
`--font_color_secondary` #2B3A4C (body, 11.6:1; was warm grey #505050, off-brand),
`--font_color_muted` #5B6878 (5.7:1), `--font_color_placeholder` #6B7787, `--font_color_primary`
#1A5FBE, `--font_color_inverse` #FFFFFF.

Inputs: `--input_border_color` #8593A3 (3.1:1, meets non-text contrast), hover #5B6878,
disabled bg #F4F6F9.

### Type (Arial; one family, hierarchy through size and weight only)

| Role | Size / line-height / weight | Token |
|---|---|---|
| Page title (h2 in .page-header) | 22px / 1.25 / 700, letter-spacing -0.01em | --font_size_header -> 1.375rem |
| Section / card title | 16px / 1.35 / 600 | --font_size_16 |
| Sub-section | 14px / 600 | |
| Body, controls, table cells | 14px / 1.5 / 400 | --font_size_14 |
| Dense secondary (meta, table secondary line) | 13px | --font_size_13 |
| Field labels, table headers, chips, hints | 12px / 1.4 / 600 (labels, headers), 400 (hints) | --font_size_12 |
| 11px | legal / version only | |
Numbers: `font-variant-numeric: tabular-nums` on amounts, counts, dates in tables and stats.
Amount columns right-aligned. IDs in mono 13px.
Topbar greeting: 16px/600, not 18px+.

### Shape, elevation, spacing, motion

- Radius by hierarchy: `--radius_sm` 6px controls (buttons, inputs, selects, small tags),
  `--radius_md` 8px surfaces (cards, tables, filter bar, banners), `--radius_lg` 12px overlays
  (modal, drawer edge, dropdown panels use md), `--radius_pill` chips/status.
- Elevation: none at rest. `--shadow_sm` (0 1px 2px rgba(13,27,42,.06)) for sticky headers only;
  `--shadow_md` (0 6px 16px rgba(13,27,42,.12)) dropdowns/popovers; `--shadow_lg`
  (0 16px 40px rgba(13,27,42,.20)) modal/drawer/toast.
- Spacing scale 4/8/12/16/24/32/48 (`--spacing-xs` .. `--spacing-2xl`). Page blocks separated by
  `--spacing-lg` (24); inside a block 16; between a label and its control 6px (field-shell gap).
- Control heights: one height everywhere, `--control_height` 36px; `_sm` 30px (in-table, dense
  toolbars), `_lg` 42px (auth forms only). Inputs, selects, date pickers, search bars and buttons
  in the same row MUST be the same height.
- Focus: `--focus_ring` 0 0 0 3px rgba(26,95,190,.32) plus border-color primary on controls.
  Every interactive element has a visible :focus-visible state.
- Motion: 120ms (hover/press), 200ms (open/close). No entrance animations on page load.
  Respect prefers-reduced-motion (already global).

## Layout standard (global classes in styles.scss; features use them, don't re-implement)

```
┌ topbar 56px: page context left · merchant scope select · env badge · user menu ┐
├ sidebar 248px navy ┬─ .page-container (padding 24px 32px 32px; max-width 1680px)─┤
│                    │ .page-header  h2 + .page-subtitle (left) │ .page-actions (right)
│                    │ [optional pf-tabs / quick-range chips]                       │
│                    │ .filters-section (filter bar)                                │
│                    │ pf-table / content                                           │
│                    │ .pagination-wrapper                                          │
```
- Left-aligned content throughout. Page header: title then subtitle 4px below, actions right,
  vertically aligned to the title's first line.
- `.filters-section` (filter bar): a CSS grid, `grid-template-columns: repeat(auto-fill,
  minmax(200px, 1fr))`, `gap: 16px`, `align-items: start`, padding 16px, background
  `--neutral_25`, 1px `--card_border_color` border, radius md. `.filter-grow` spans 2 columns
  (1 on mobile). `.filter-actions` spans the full row (`grid-column: 1 / -1`), flex, gap 8px,
  `justify-content: flex-end`, wraps. This fixes fields misaligning when one has a hint, and the
  actions overflowing at 390px. On mobile: one column; actions wrap and each button can grow.
- Button roles in a filter bar: Search = primary; Reset = ghost ("Reset" / "Reset filters");
  Export = secondary (neutral). Only one primary per bar.
- `.form-grid`: grid auto-fit minmax(260px,1fr), gap 16px; `.form-actions` right-aligned,
  primary last (rightmost); on mobile stacked full-width, primary on top.
- Cards (`pf-card`): white, 1px `--card_border_color`, radius md, no shadow; header 16px/600 with
  a divider below; body padding 20px (16px mobile).
- Mobile (<768px, test at 390px): page padding 16px; NOTHING may make the page itself scroll
  sideways. Wide tables scroll inside their own container (`overflow-x: auto` on the table
  wrapper). Tab bars scroll horizontally inside themselves (no clipped labels, no wrap into
  ragged rows). Page actions go full-width under the title.

## Components (visual spec)

- Buttons (`pf-button`), height 36 (sm 30, lg 42), radius 6, 14px/600, padding 0 14px, icon gap
  6px, icon 16px:
  - primary: PayFlow Blue fill, white text; hover `--color_primary_dark`; active pressed.
  - outline: white, 1px `--color_primary_border`, blue text; hover `--color_light_background`
    and border primary. For secondary actions that should still read as "blue" (e.g. "New test
    payment" next to nothing else).
  - secondary: CHANGED from navy fill to neutral: white bg, 1px `--neutral_300` border,
    `--font_color_tertiary` text; hover `--color_neutral_background`, border `--neutral_400`.
  - ghost: transparent, `--font_color_secondary` text; hover `--color_neutral_background`.
  - warning (destructive): `--color_warning_fill`, white text; hover `_fill_hover`.
  - link: inline blue text, underline on hover.
  - disabled: 0.5 opacity is NOT enough alone; use `--input_background_disabled` bg,
    `--font_color_placeholder` text, border `--card_border_color`, cursor not-allowed.
- Inputs/selects/date/search/textarea: 36px, radius 6, border `--input_border_color`, 14px text,
  12px label above (600, `--font_color_tertiary`, no colon), hint/error 12px below. Invalid =
  amber border + amber focus ring + message in `--color_warning_dark` with a warning icon. One
  leading icon max; never two calendar icons (hide the native picker indicator or the custom
  icon, not both visible).
- Table (`pf-table`): container 1px border radius md, `overflow-x: auto`. Header row bg
  `--table_header_background`, 12px/600 `--color_neutral` sentence case, height 40px, sticky
  where the component supports it. Body rows min-height 44px, 14px, divider `--divider_color`,
  hover `--row_hover_background`, selected `--row_selected_background`. Cells padding 10px 16px.
  Numeric columns right aligned + tabular. Empty state INSIDE the body area: centered icon (24px,
  `--neutral_400`), a 14px/600 line ("No transactions for these filters") and a 13px muted hint;
  min-height ~160px. Loading = skeleton rows, not a blank band. Footer (count + page size +
  pagination) 13px muted, top divider.
- Status chips/badges (`pf-chip`, `pf-badge`): pill, height 22px, 12px/600, padding 0 8px, 6px
  dot before the label. success: bg `--color_success_background`, text `--color_success_dark`,
  dot `--color_success`; failed/warning: amber bg/text/dot; pending/info: primary soft bg,
  primary text; neutral: neutral bg/text. Filter quick-range chips (Today/Yesterday...): 30px
  tall, radius pill, 13px; unselected white with `--neutral_300` border and body text;
  selected primary soft bg + primary border + primary text + check icon.
- Tabs (`pf-tabs`): underline style, 14px/600, inactive muted, active primary text with a 2px
  primary bar; bottom border `--divider_color` across the full bar. Bar is one row that scrolls
  horizontally on overflow (scrollbar hidden), never clipped.
- Banners (`pf-notification-banner`, api-pending): radius md, 1px border in the tone's border
  token, tone background, 16px icon in tone colour, title 14/600 + body 13px. No thick left
  stripe.
- Modal: radius 12, shadow lg, header 18px/600 with close button, body 20px padding, footer
  right-aligned actions with top divider. Drawer: same header/footer, full height, width per
  component, full width on mobile.
- Dropdown panels (select, multi-select, user menu, date popover): radius md, 1px border,
  shadow md, 4px padding, options 36px tall, hover neutral bg, selected primary text + check.
- Toast/snackbar: navy surface, white text, radius md, shadow lg; tone shown by a coloured icon,
  not a coloured fill.
- Stats widgets: no shadow, 1px border, label 13px muted, value 24px/700 tabular navy, delta in
  success/amber text.
- Empty states (`pf-empty-state`): centred, 40px icon in a 64px `--color_neutral_background`
  circle, title 16/600, text 14 muted, optional action.

## Copy rules (only touch copy where it is visibly wrong; keep meaning)
Sentence case for labels, buttons, tabs, table headers, menu items. Verbs on buttons. No colons
on labels. No "!" in UI copy. Expand cryptic labels only if obvious ("Search Popup" -> "More
filters" only if that's what it opens; check the code).

## Out of scope / do not
- Do not add or remove pages, menu items, routes or features. Never reintroduce card
  tokenization or any dropped feature listed in docs/reference-port/PROGRESS.md.
- Do not change component public APIs (inputs/outputs/selectors) in a breaking way.
- Do not touch `vpay2/` (API) or `docs/` except where told.
- Do not run `ng build` (agents share one tree; parallel builds collide in dist/.angular).
  Instead the dev server (`ng serve` on :4300, already running, watch mode) recompiles on save:
  check `tail -40 the ng serve output` for errors after your
  edits. Errors in other agents' files are not yours to fix.
- Do not start/stop servers. API is on :4000, panel on :4300. Port 4200 is a DIFFERENT app
  (the reference panel); never use it.

## Screenshot tool
`node docs/reference-port/css-revamp/shot.mjs <outDir> <width> <route> [route...]`
Logs in as the seeded admin, shoots `<outDir>/<route_slug>-<width>.png` (full page), writes
`<outDir>/report-<width>.json` with console errors, HTTP >=400 and elements wider than the
viewport (`overflow.docScrollWidth > viewport` = page scrolls sideways = BUG). Append
`@click=<css selector>` to a route to click something (a tab, a row, a button that opens a
drawer) and shoot again as `<slug>-click-<width>.png`. Use your own outDir under
`a scratch folder of your choice`. Look at the PNGs with
the Read tool. Shoot 1440 and 390. Expected 404s: endpoints not built yet show
`pf-api-pending-banner`; that is by design, not a bug.

## Round 2 conventions (decided after the first QA sweep; these override anything above)

- Failed status chips stay NAVY (pf-badge.mapping.ts, asserted by tests; CLAUDE.md allows navy
  for failed). Amber is for warnings, invalid fields and destructive buttons.
- Order inside `.filter-actions`, left to right: [Reset (ghost)] [Advanced search / Export
  (secondary)] [Search or Apply (primary, last)]. Export lives in `.filter-actions` as one
  secondary button (or CSV/PDF as two secondary buttons there), never in a separate row.
- Order inside `.page-actions`, left to right: refresh (ghost icon-only) first, then secondary,
  then the primary action last. A tab-specific "Add ..." action belongs in the page header
  actions or a toolbar row above the table (`.table-toolbar`: helper text left, actions right,
  full-width actions on mobile), never inside the filter bar.
- Every control in a filter bar has a visible label (12px/600). No placeholder-only filters.
  Placeholders do not end with "...".
- Page titles, tab labels, dialog titles, table headers and menu items: sentence case, acronyms
  kept (BIN, KYC, SMTP, MID, ID, IP, OTP, UPI, P&L, SL). No trailing full stop on page subtitles.
- Sidebar labels in side-access.config.ts double as permission keys matched against the
  permissions returned at login (app.permissions.ts childLabel/parentLabel). NEVER change a
  string that is used for matching. Display text must come from a separate display label
  (or a display-only transform) so permissions keep working. Verify by reading how
  SimpleAccessService / adminPermissionGuard match before changing anything.
- Dates: one display format app-wide through the shared date util/pipe: 'dd MMM yyyy, HH:mm'
  (24h; add ':ss' only where seconds matter, e.g. audit/activity detail). No ISO strings or
  locale defaults in the UI. CSV/PDF export formats may stay as they are.
- Do not add `[loading]` to a filter bar's Apply/Search button if that disables it during a
  background refresh: the user must be able to re-apply with corrected filters (requests go
  through switchMap). Show loading in the table/section instead.
- Unit tests: do NOT run ng test (parallel runs collide in the shared build cache); the lead
  runs the full suite at the end. Before changing any visible string, grep the *.spec.ts files
  for it and update the assertion in the same change. Specs must keep testing behaviour.
