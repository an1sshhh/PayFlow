**Internal**

# PayFlow admin panel redesign

Branch: `feature/panel-redesign`. Approved direction: our own components on Angular CDK (option 1).

## Intent

Replace every `vms-*` component with a new PayFlow set and make the panel look and work like a major fintech's
product, on phones, tablets and desktops. The people using it are operations staff who scan payments, look for
problems and change merchant settings all day. Speed of reading comes first.

**Goals.** No `vms` component, class or selector left. One visual language. Usable from 360 px wide up.
**Non-goals.** New features, API changes, a dark theme, a new dependency.
**Anti-goals.** Decoration behind data. Any change to requests, permissions, validation, routes or stored values.

## Approaches considered

1. **Own set on Angular CDK (chosen).** Distinct look, no new dependency; we write the components.
2. PrimeNG or similar. More parts ready-made; generic look, new dependency.
3. Restyle and rename the current set. Quickest; still the same components, which is not what was asked.

## Revision 3 (current; wins wherever it disagrees with revision 2)

On 2026-12-27 the owner found revision 2 shabby and too close to the usual white-and-blue VePay look. They asked for a
panel that is simple, informative, not flashy, and built on the PayFlow logo, and picked a light analytics panel as the
reference: grouped sidebar, attention cards with coloured header strips, and a grid of small charts with one big number each.

- **Identity.** The owner asked for a purple PayFlow identity built on `#59176B`, covering the whole product. The logo keeps
  its folded P in purple. Ramp: `#FBF7FC` `#F3E8F6` `#E4CCEA` `#CDA3D8` `#AE70BF` `#8B3AA3` `#702488` `#59176B` `#411050` `#2A0B33`.
- **Colour.** White page. Sidebar `#FBF7FC`, selected item `#EFE0F3` with `#59176B` text. Text `#25122C`, secondary `#6B5A72`,
  hairlines `#EDE6EF`. `#59176B` is the primary button, links, focus, selection and the main data colour; `#D08BE3`, `#B983C9`
  and `#E4CCEA` support it. Green only for success, amber only for failure or warning, always with text. No blue, no red.
  Arial only.
- **Sign-in.** Form at the left on white; at the right a `#59176B` panel with the logo's folds very large, cropped, in two
  neighbouring purples and one light tip. The panel is hidden on phones.
- **Dark mode.** The panel has Light, Dark and Same as device, chosen in the user menu (and on sign-in), kept per browser; Light is
  the default. Same layout, only token values change: page `#160D1A`, sidebar and cards `#1F1424`, raised layers `#291B30`,
  hairlines `#3A2A42`, text `#F3ECF5`, secondary `#B7A5BE`, primary button `#8B3AA3` with white text, links and selection
  `#D9A8E6`, main data `#B56BCB`, support `#7A3D8C` and `#E4CCEA`, success `#7FD9A8` on `#173325`, warning `#F0B45E` on
  `#3A2912`. Every pair at least 4.5:1. Exports, PDFs, emails and customer payment pages stay light.
- **Beyond the panel.** The owner also approved the purple look for PayFlow's payment pages, emails and server-made reports.
  Looks only: no request, response, form field, script behaviour or merchant's own branding changes.
- **Type.** Page title 30 bold with tight tracking and a one-line grey summary under it. Big numbers 30 bold. Body 14.
  Sentence case; no capitals-only labels.
- **Shape.** Buttons 38 px with 9 px radius, secondary white with a hairline and soft shadow. Cards 12 px radius. Status is a
  small tinted tag. Tabs are a grey segmented control.
- **Sidebar.** 236 px, search as its first entry, groups with small grey names, user at the foot. No top bar on desktop. On
  phones a 58 px bar with menu, logo and search.
- **Dashboard.** Title, date, filters and export in one row. Four attention cards (strip, number, one sentence, one action).
  Then a three-column grid divided by hairlines; each cell answers one question with a number, a plain label, an optional
  change tag and one small chart. The captured-rate cell uses a ribbon with the logo's slanted light tip. All other existing
  detail stays below, behind its tabs.
- **Lists.** Segmented status tabs left, filter buttons right, then a bordered table with 50 px rows.

## Visual language (revision 2)

The owner rejected revision 1 (navy sidebar, glowing glass chart) and named the Stripe Dashboard and the Juspay
dashboard as the direction. We take their patterns, density and restraint. We do not copy logos, brand colours,
illustrations, copy or code. Reference images and Blend's published values are in the session scratchpad (`ref2/`).

**What they share, and we adopt.** A white product with a barely tinted sidebar. Hairlines instead of blocks of colour.
Small, precise type with grey labels above dark values. One accent colour, used for selection and action only. Charts
as thin lines on white. Tables as the centre of the product.

**Colour** (all through tokens in `src/styles/_tokens.scss`; pages contain no hex values)

| Token role | Value | Use |
|---|---|---|
| Page and surface | `#FFFFFF` | Always |
| Tint 1 | `#FAFBFC` | Sidebar, table header, footer rows |
| Tint 2 | `#F3F5F8` | Hover, selected navigation item, segmented control |
| Line | `#E1E5EB`; strong `#C9D0DA` | Hairlines; control borders |
| Ink | `#0D1B2A` | Values, headings |
| Slate | `#526075`; quiet `#68758A` | Labels, secondary text (both at least 4.5:1 on white) |
| Blue | `#1A5FBE`, tint `#EAF1FB` | Links, primary button, selection, focus, main chart line |
| Green | text `#1F7A4A`, tint `#E8F6EE`, mark `#3CB371` | Success and favourable change |
| Amber | text `#8A5814`, tint `#FCF4E3` | Failure, warning, unfavourable change, destructive actions |

No red, although both references use it: the brand rules reserve it. No navy surfaces inside the signed-in panel.
Status always has text as well as colour.

**Type.** Arial (`'Inter', Arial, Helvetica, sans-serif`; the local `Inter` face only carries the dirham sign and stays
first). Page title 24 bold, section title 16 bold, body and table cells 14, labels and table headers 12 or 13 slate, metric
values 24 regular. Tabular figures for amounts and IDs; amounts align right. Sentence case.

**Shape.** Controls 6 px radius, surfaces 8 px, dialogs 12 px. Controls 32 px high on desktop, 40 px on touch. Hairline
borders; shadows only on floating layers, plus a 1 px soft shadow on secondary buttons.

**Motion.** Only in answer to an action, 120 to 200 ms.

## Layout (revision 2)

    +-----------+----------------------------------------------+
    | logo      | [ Search pages            Ctrl K ]      (PM) |
    | Dashboard +----------------------------------------------+
    | Merchants | Transactions                     [ Export ]  |
    | Payments  | All  Captured  Failed  Refunded              |
    |   Trans.  | [+ Date] [+ Status] [+ Amount] [More]  Clear |
    | Reports   | table .....................................  |
    | Setup     | 1-10 of 1,182                        < 1 2 > |
    +-----------+----------------------------------------------+

- **Sidebar:** 248 px, tint 1, hairline on the right. Items 32 px, 14 px text, 16 px line icons in slate. The current item
  has tint 2 and blue text and icon. No solid pills. Collapses to 56 px icons; drawer on phones.
- **Top bar:** white, 56 px, hairline below. A search field (Ctrl or Cmd K) that jumps to pages in the user's own menu;
  client side only. The page title appears once, on the page.
- **Dashboard:** date range and comparison controls, then a row of metric tiles (Stripe's pattern): label, value, change.
  Selecting a tile outlines it in blue and switches the single chart below: current period as a solid blue line,
  previous period as a dotted grey line, few gridlines, axis on the right. Only series the page already loads; a metric
  without a series is a plain tile that cannot be selected. Then attention items, then breakdown tables in Juspay's
  manner: a number with a small change chip beside it, and a column total in the header where the data has it.
- **Lists:** status tabs, then filter pills that open a small popover each and turn into "Status: Captured x" when set
  (Stripe's pattern). Rows about 44 px. Row click opens the detail. Under 768 px, rows become compact list items: main
  value and status on the first line, supporting text on the second, not a stack of label and value pairs.
- **Detail:** amount and status first, then bordered sections with a title row and a grid of small grey labels over dark
  values (Juspay's pattern), and a timeline. Technical data collapsed.
- **Sign-in:** a compact form in a white card with a hairline border, centred on a plain white page. No decoration. The
  owner approved revision 2 on 2026-12-27 and asked for the blue fluted-glass band to be removed; do not bring it back.
- **Forms and settings:** section title and explanation at the left, fields at the right on wide screens; one column on
  phones. Dialogs full screen under 768 px with pinned header and footer.
- No page scrolls sideways at 360, 390, 768, 1024, 1440 or 1920. Touch targets at least 40 px on touch screens.

## Components

Location `src/app/ui/<name>/`, selector `pf-<name>`, class `Pf<Name>Component`, exported from `src/app/ui/index.ts`.
Standalone, `OnPush`, signal inputs where the consumer allows it. Built on `@angular/cdk` (overlay, a11y, listbox).

They are new implementations with new markup and styles. **Public data contracts stay the same** (input and output
names, value shapes, `ControlValueAccessor` behaviour, content slots), so page logic does not change. A contract may be
extended, never silently altered.

Needed: button, icon, spinner, card, flex, modal, confirmation-dialog, toast, alert, badge, empty-state, tabs, input,
text-area, select, checkbox, switch, field-group, validation-message, date-picker, month-picker, date-filter,
file-upload, search, search-bar, filters, table, pagination, chart-card. Not used anywhere, so deleted without a
replacement: the other 23.

Accessibility floor: visible focus, full keyboard use, focus trapped in dialogs and returned on close, labels tied to
fields, 4.5:1 text contrast.

## Plan

1. **Foundation:** test baseline and screenshot harness; tokens; components.
2. **First pages:** page frame and navigation, sign-in, dashboard, Transactions. Review, fix, show screenshots.
   **Stop for the owner's approval of the look.**
3. **Conversion:** the remaining pages, by feature folder.
4. **Removal:** delete all `vms` components, styles and unused assets; rename icon folders, including the paths the API
   sends in `server/middleware/acccess.js`; update the guides.
5. **Verification:** production build, type-check, lint not worse than the baseline, tests against the baseline, every
   route at phone, tablet and desktop widths.
