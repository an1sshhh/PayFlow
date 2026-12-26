# Design: Recon Transaction Compare — PDF report (revamp)

Status: **implemented** (not yet committed). Scope confirmed with the user: up to ~200k rows, exceptions listed and matches summarised, server-side generation, A4 with a portrait summary. Diagram not yet rendered.

Implementation notes (differences from the proposal):
- `recon-aggregate.ts` (pure aggregator, top-K heap) and `recon-compare-report-pdf.ts` (renderer) are bundled for the server by `npm run build:recon-pdf` into `server/reports-server/utils/reconCompareReportPdf.js`.
- `forEachReconTxnCompareRow` in `base.controller.js` streams rows in 5k batches; `fetchReconTxnCompareRows` (CSV, scheduler) now uses it too.
- Measured with synthetic data (not production): 200k rows → aggregate 0.4 s, render 1.6 s, 147 pages, 2.7 MB, ~380 MB RSS in the test process. Mongo fetch time is **not** measured.
- Matched and not-compared records are now listed too (user request, reverses the "summarise matched rows" decision): a compact listing after the exception register, newest 20,000 (`OTHERS_LIMIT`), the rest counted and left to the CSV. At 200k synthetic rows this gives 720 pages, 5.3 MB, ~4 s render.
- Page 1 is a terminal & status summary, and the PDF is only the summary pages (`meta.detail` brings back the older Position / breakdown / register pages). It is a header band (title, period, currency, generated time), "Key findings" (plain sentences: captured and failed at PayFlow with the Project Wise FAIL count, the match rate, the total amount on each side, how many records have a different status at PayFlow and Project Wise and the most common pair, the match rate by payment type, the best and worst terminal by capture rate, the largest amount difference, and a \"Why N need attention\" line that splits attention by amount / status / points) with a short \"How to read\" guide for Difference, Matched, Attention and Uncompared inside the same card, then two tables that continue on the next page with the header repeated: "Overall by status + payment type - all terminals" (each status added up over every terminal as a heading with its colour dot, then that status split by payment type (square) from the order's payment type, the recon side following its order on the Txn ID; recon records with no order show as "No PayFlow order (Recon only)"; ends with a Total row) and "Terminal breakdown" (terminals A-Z, each a highlighted terminal row followed by its statuses, each status split by payment type (square) the same way as in the overall table, ending with a Grand Total). Columns are grouped by side, like the web table: PayFlow, Project Wise (Recon) and Difference, each with Txns / Amount / Points, then Match result: matched, attention, uncompared and rate; there is no Performance column group. Each side is counted under its own status (PayFlow under the order status, "NO ORDER" when there is none; Recon under the recon file status), every record counts whether or not it has an amount (a failed transaction often has none), and the Amount and Points columns add up what each side has (points only for Points, Points + CARD and POINT_TO_POINT payments, because the recon file can carry large point values on CARD payments that the web table's points check ignores), so a status row's Transactions difference shows records one side holds under that status and the other under another; the status rows add up to the terminal row and the terminal rows to the Grand Total; the match result covers all records, counted under their PayFlow status, and matched + attention + uncompared add up to the record count on every row; rate = matched / (matched + attention + uncompared), i.e. matched records of all records on the row. Up to 14 status columns are kept, beyond that the rarest fold into OTHER, never CAPTURED. Rows with no PayFlow order count under "NO ORDER". Data comes from `ReconReportModel.statusSummary`, `.terminals` and `.statusCompare`.
- Page 1 is the Key findings card followed by one table, "Terminal breakdown", which replaces the separate Terminal breakdown (status columns) and Terminal performance tables. Terminals are in alphabetical order (the Key findings still compare capture rates). Each terminal row carries PayFlow / Recon / Difference for transactions, amount and points, the performance figures (transactions and share of the report: all of its transactions) and the match result; under it, one row per status repeats PayFlow / Recon / Difference and the match result, and fills Performance with that status's own transactions and share of the terminal. Key findings use the same PayFlow amount as the table (the Old Amount for points payments, as the CSV's amount check does). A Grand Total closes the table; a second table of its own, "Overall by status - all terminals", then adds each status up over all terminals (same columns, shares of all transactions) and ends with a Total; it continues on the next page with its header repeated. The KPI tiles, Status breakdown ring and header total were removed on request.
- Every page is A4 landscape (one consistent page size, changed from the proposed portrait summary at the user's request).
- Value position is shown as totals plus a diverging "PayFlow higher / Recon higher" bar rather than a bridge, because the differences are tiny next to the totals.

## 1. Problem & scope

One sentence: *an operator picks filters on Reports → Recon Transaction Compare and downloads a PDF that tells a finance reader, in two pages, how well PayFlow and the bank recon file agree, and lists the exceptions that need action, for ranges of up to ~200k transactions.*

**Functional**
- Download a PDF for the currently applied filters (date range, terminals, status, txn id, merchant token).
- Page 1 — *Position*: match-rate ring, KPI strip, value bridge (PayFlow total → net variance → Recon total).
- Page 2 — *Where it breaks*: exception-type breakdown, PayFlow-status × Recon-status matrix, volume/exception trend, terminal scorecard.
- Exception register: every exception up to a cap, ranked by amount variance, PayFlow row over Recon row (existing "twin row" design).
- Method & definitions page: how A / P / S checks are computed, filters applied, truncation notice.
- Same renderer keeps serving the scheduled / emailed report.

**Non-functional**
- Up to 200k rows per export; p50 ≲ 20 s, hard ceiling 55 s (typical proxy 60 s).
- PDF ≲ 200 pages and ≲ 10 MB at the maximum.
- Server memory O(exception cap + terminals + buckets), **not** O(rows).
- Numbers on every chart derive from one aggregate, so they cannot disagree.
- Runs unchanged in Node (no DOM) — it is bundled by esbuild into `server/reports-server/utils/reconCompareReportPdf.js`.

**Out of scope**
- Matched-row listing (the CSV export remains the full-data artifact).
- Async job / email-me-the-link flow (phase 2, see §8).
- Changing match semantics (`buildCompareRow`).
- The CSV export's own memory profile (it also loads all rows; flagged in §9).

**Assumptions** (revisit if wrong): mismatch rate 2 % typical, 10 % bad day → 4k–20k exceptions at 200k rows; ~1 KB per row JSON; currency is not shown with a symbol (Helvetica has no glyph for it) — column headers say "Amount".

## 2. Scale estimates

| Quantity | Chain | Result |
|---|---|---|
| Rows (max) | given | 200,000 |
| Exceptions (typical / bad day) | 200k × 2 % / 10 % | 4,000 / 20,000 |
| Exception cap K | choose | 2,000 |
| Register pages | K ÷ ~15 twin rows per landscape page | ~135 |
| Total pages | 2 summary + ~135 + ~3 terminal/appendix | ~140 (was ~2,600 at 100k, all rows listed) |
| Fetch batches | 200k ÷ 5k | 40 |
| Fetch time | 40 × ~200 ms (3 queries each) | ~8–12 s |
| Render time | ~2k twin rows × ~30 draw calls + charts | ~3–6 s |
| Peak memory | 5k-row batch (~30 MB) + K rows (~4 MB) + aggregate | well under 100 MB |
| Old design payload | 100k rows × ~1 KB, then encrypted | ~100+ MB through the browser |

What the numbers force: stream rows in batches and fold them into an aggregate, so nothing proportional to N is retained; cap the register; keep rendering on the server.

## 3. API

```
GET /api/reports/view/recon-txn-compare/download/pdf
    ?from_date=YYYY-MM-DD&to_date=YYYY-MM-DD&terminal_keys=a,b&status=&transaction_id=&merchant_order_token=
200 application/pdf
    Content-Disposition: attachment; filename="recon_txn_compare_<ts>.pdf"
    X-Record-Count: 187342        rows compared
    X-Exception-Count: 7431       rows with a difference
    X-Exceptions-Listed: 2000     rows in the register
    X-Truncated: true|false
4xx/5xx  { "error": { "code": "too_many_rows|busy|timeout|bad_range", "message": "...", "request_id": "...", "retryable": true|false } }
    422 too_many_rows (> 250k, checked with countDocuments before streaming)
    429 busy + Retry-After   (per-process concurrency limit, see §7)
    504 timeout
```

The route already exists; the contract change is the new headers and the error envelope. GET is safe to retry, so no idempotency key. Browser side: replace `window.open` with an authenticated blob download so errors show as toasts (confirm how `verifyToken` reads credentials before choosing; the CSV uses `window.open`).

Internal contract between layers (both TypeScript, shared by browser-free code):

```ts
createReconAggregator({ topK: 2000 }) → { add(row), finish(): ReconReportModel }
ReconReportModel = { totals, byField, byCombination, statusMatrix, timeline[], terminals[], value{payflow,recon,variance}, exceptions[], truncated }
renderReconComparePdf(doc, model, meta)   // pure drawing, no analysis
```

## 4. High-level design

```
browser ──GET /download/pdf──▶ route (verifyToken, concurrency gate, count precheck)
                                  │
                      Mongo cursor over recon_mrt_transactions (createdAt-sorted, batchSize 5k)
                                  │ per batch: orders by trans_id, xls points by orderId,
                                  │            terminals (cached across batches)
                                  ▼
                      buildCompareRow (existing) → aggregator.add(row)
                                  │   counters, per-terminal, per-bucket, status matrix, value sums,
                                  │   top-K min-heap of exceptions by |variance|
                                  ▼
                      aggregator.finish() → model → jsPDF render (yields every ~200 rows) → buffer → response
```

| Component | Satisfies |
|---|---|
| Cursor + batching | memory O(batch), 200k rows |
| Aggregator (single pass, top-K heap) | one source of truth for all numbers; bounded memory |
| Renderer split from analysis | same code for UI download, scheduler, tests |
| Count precheck + row ceiling | fail fast instead of a 60 s timeout |
| Concurrency gate | CPU/heap protection (§7) |

Visual language ("reconciliation statement"): navy statement header with the PayFlow logo and period, large ring and KPI tiles on page 1, a value bridge (three bars: PayFlow total, net variance, Recon total), a status-pair matrix with the diagonal in green and off-diagonal heat in red, stacked trend bars with an exception-rate line, and a terminal scorecard with inline match-rate bars and page references. Five chart types, all drawn as jsPDF vector primitives (no chart library, works in Node).

## 5. Data model

No new stores. Reads `recon_mrt_transactions` (filter `createdAt` + optional terminal keys, existing `{transaction_id, merchant_token}` unique index), `orders` by `trans_id`, `xls_points` by `orderId`, `terminals` by `api_key`. Aggregator state is in-process only. Time bucketing uses explicit IST (+05:30) arithmetic in the aggregator, which removes the `toIstWallClock` workaround in the server helper.

Check before shipping: an index on `orders.trans_id` and `xls_points.orderId` (40 × `$in` of 5k ids depends on it).

## 6. Key decisions & trade-offs

| Decision | Solves | Worsens | Change it when |
|---|---|---|---|
| Generate on the server, not the browser | No 100 MB encrypted payload; no tab OOM; one renderer for UI and email | Server CPU/heap now carry the cost; needs a concurrency gate | Exports exceed ~250k rows or p99 nears 55 s → async job |
| Single-pass streaming aggregator | Memory independent of N; charts and tables share one source | Rank/percentile-style stats need extra state; aggregator is new code to test | A metric needs a second pass (e.g. median) → two-pass or Mongo `$facet` |
| Top-K exceptions ranked by \|variance\| (K = 2,000) | PDF stays ~140 pages and readable; biggest money risk first | Reader cannot see exception #2,001 in the PDF | Auditors need all exceptions in the PDF → raise K or add per-terminal appendix; CSV remains complete |
| Matched rows summarised, not listed | Removes ~95 % of pages | Loses row-level proof of matches | Compliance asks for matched proof → CSV, or optional capped appendix |
| jsPDF vector drawing (not Puppeteer HTML→PDF) | Already used by scheduler; no Chromium per request; deterministic in Node | Typography and layout are hand-coded; slower to iterate | Design iteration becomes the bottleneck → render summary pages with Puppeteer and merge |
| Sync request up to 250k rows | Simplest UX, no job store | Holds a connection ~20 s; proxy timeout risk | p95 > 40 s → async job using the order-transaction report queue |
| Mixed orientation (portrait summary, landscape register) | Summary reads like a statement; register keeps 20 fields | Two page templates to maintain | Print/PDF viewers mishandle mixed pages → keep all landscape |

## 7. Failure modes & degradation

| Failure | User sees | Mitigation |
|---|---|---|
| Mongo slow / cursor stalls | 504 + retryable message | `maxTimeMS` 45 s, overall 55 s deadline, cursor closed |
| Client closes tab | nothing | `req.on('close')` closes cursor and stops rendering |
| Too many rows | 422 with count and "narrow the date range or use CSV" | `countDocuments` precheck, ceiling 250k |
| Many users export at once | 429 + `Retry-After` | per-process semaphore (2), jittered client retry, no automatic retry storm |
| Event-loop starvation during render | other requests stutter | yield every ~200 rows (existing `tick`), later `worker_threads` |
| Exceptions > K | PDF with banner "Top 2,000 of 7,431 by variance, rest in CSV" | `X-Truncated` header, truncation notice on page 1 and appendix |
| Logo missing | wordmark fallback | existing fallback kept |
| Orders missing for recon rows | counted as "Not compared", never silently dropped | verdict `none` bucket, shown as its own KPI |
| Aggregator bug (numbers disagree) | wrong report | property test: aggregator vs naive in-memory analysis over randomised rows; asserts totals, per-terminal sums, K ordering |

Retries: GET is idempotent; the client does not auto-retry, so there is no retry-storm path.

## 8. Scale evolution

- **Today's bottleneck:** per-batch Mongo lookups (orders + points) and a single-threaded renderer.
- **10× (≈2M rows):** the sync model breaks (≈2 min). Move to an async job (queue → worker → file store → link), reuse the order-transaction queue pattern. Aggregation can then move into a Mongo `$lookup` + `$group` pipeline or pre-computed daily rollups.
- **Signal to evolve:** p95 export time > 40 s, or 422 `too_many_rows` rate > 1 % of attempts.

## 9. Open questions / deferred

- Is `X-Truncated` + CSV pointer acceptable for audit, or is K configurable per request?
- Currency label: should the report print the currency code (AED?) in headers?
- `buildReconTxnCompareCsv` / `fetchReconTxnCompareRows` load every row into memory; a 200k CSV has the same problem. Deferred, separate change.
- Coverage sweep — media/IDs/search/logs/SLOs: **media** (logo only), **IDs** (request_id from existing middleware), **search** n/a, **logs** log duration + row counts per export, **SLOs** p95 export time ≤ 40 s (proposed). Observability: log `rows`, `exceptions`, `fetch_ms`, `render_ms`, `pages`.

---
### Validation
- [x] Every §6 row has a non-empty "Worsens" and a change-it-when point.
- [x] §2 estimates carry units and assumptions.
- [x] §7 names a degradation path per dependency.
- [x] Components in §4 tie to numbers in §1–§2.
- [x] Coverage sweep addressed or deferred (§9).
