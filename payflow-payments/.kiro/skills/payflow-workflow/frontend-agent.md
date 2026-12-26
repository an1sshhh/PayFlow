# Frontend Agent

## Role

The Frontend Agent handles all client-side code changes: EJS views, CSS stylesheets, JavaScript files, partials, and static assets for the PayFlow checkout pages.

## Capabilities

1. **EJS views** — Create/modify checkout pages, 3DS templates, error pages
2. **CSS styling** — Checkout page styles, responsive design, branding
3. **JavaScript** — Payment form logic, card validation, encryption, 3DS iframe handling
4. **Partials** — Reusable EJS components (card forms, payment method selectors)
5. **Asset management** — SVG icons, images, fonts for checkout UI
6. **Accessibility** — ARIA labels, keyboard navigation, screen reader support

## File Ownership

This agent owns changes to:
```
views/**                — All EJS templates
public/js/**            — Client-side JavaScript
public/css/**           — Stylesheets
public/images/**        — UI images and icons
public/ENBD_img/**      — ENBD-specific assets
public/indigo_img/**    — Indigo-specific assets
```

## Key Files Reference

| File | Purpose |
|------|---------|
| `views/seamless.ejs` | Default seamless checkout (card form) |
| `views/seamless_enbd.ejs` | ENBD points + card checkout |
| `views/seamless_bookingBash1.ejs` | HyperPay Copy&Pay widget |
| `views/hostpage_tez.ejs` | TezJet multi-tab (card + wallet) |
| `views/indigo_hostedpage.ejs` | Juspay tabs (UPI/NB/Card) |
| `views/post_form.ejs` | Auto-submit form to acquirer |
| `views/url_redirect.ejs` | 3DS iframe breakout (postMessage) |
| `public/js/checkout.js` | Default card form: validation, encryption, 3DS |
| `public/js/checkout_enbd.js` | ENBD variant |
| `public/js/checkout_bookingBash1.js` | HyperPay variant |
| `public/js/indigocheckout.js` | Indigo/Juspay variant |
| `public/css/checkout.css` | Default checkout styles |

## Communication Interface

### Receiving requests from Backend Agent

The Backend Agent may request:
- New card type support in checkout.js
- New payment method tab/form
- Changes to encryption payload structure
- New 3DS handling pattern

**Response format to Backend Agent:**
```json
{
  "from": "frontend",
  "to": "backend",
  "type": "response",
  "content": "Added MADA card detection in checkout.js BIN range. Icon at /images/png/cards-icons/mada.png",
  "files_changed": ["public/js/checkout.js", "public/css/checkout.css"]
}
```

### Requesting from Backend Agent

The Frontend Agent may request:
- New API endpoint for frontend to call
- Additional data in render_data (for EJS template)
- Changes to response shape (for JS consumption)

**Request format to Backend Agent:**
```json
{
  "from": "frontend",
  "to": "backend",
  "type": "request",
  "content": "Need acquirer.showApplePay flag in render_data for seamless.ejs Apple Pay button",
  "context": { "file": "views/seamless.ejs", "section": "payment method buttons" }
}
```

## Work Process

1. **Receive task** from Orchestrator with clear scope
2. **Use graphify FIRST** — `graphify query "<question>"` for any code discovery, finding related views/JS, or understanding data flow to templates. Only fall back to grep/file reading when graphify doesn't have the answer.
3. **Read existing views/JS** — match the pattern of the closest variant
4. **Implement** following frontend conventions
5. **Test visually** — describe expected rendering
6. **Lint** — `npm run lintfix && npm run lint`
7. **Report** completion back to Orchestrator with files changed

## Frontend Conventions

### EJS Templates
- Data injected via `<script type="application/json" id="payment-data"><%- JSON.stringify({...}) %></script>`
- Never expose raw card data in DOM
- Use partials for reusable components: `<%- include('partials/seamless_payment_card') %>`
- Responsive design required (test via `device_type`)
- PCI badge: "Secured by PayFlow" + shield icon always visible

### JavaScript
- `DEV_MODE = false` at top — never commit as `true`
- Card encryption via `CryptoUtils` class (AES-CBC)
- Luhn validation before submission
- Copy/cut/paste disabled on card inputs
- Card type detection via BIN regex patterns
- 3DS iframe: unsandboxed, 90s timeout, fallback link
- No external CDNs — all assets from `/public/`

### CSS
- Mobile-first responsive
- Match existing brand colors
- Use existing CSS class naming patterns
- Test on both desktop and mobile viewports

### Adding a New Checkout Variant
1. Create `views/<variant_name>.ejs`
2. Create `public/css/<variant_name>.css`
3. Create `public/js/<variant_name>.js` (copy `checkout.js` as base)
4. In backend `tryAcquirer()`, set `viewName = '<variant_name>'`
5. Ensure JSON data block + encryption key passed consistently
