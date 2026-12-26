/**
 * Report Sections PDF renderer
 *
 * Turns the data from reportSections.service#getSections into HTML blocks for the Payment
 * Transaction Report PDF (printed by Puppeteer in transactionsReportExport.service#buildPdf).
 * The numbers, rules and wording follow the on-screen sections
 * (src/app/reports-server/report-sections/report-sections.component.ts and report-sections.util.ts),
 * so a scheduled PDF reads like the report page. A PDF cannot be clicked, so:
 *   - tables show all their rows (up to SECTION_ROW_LIMIT) instead of the first 10,
 *   - the heatmap prints the transaction count in each cell (there is no hover readout),
 *   - per-currency views (ticket sizes, terminal settlement) get one block per currency,
 *   - the transaction trend is a table of time buckets.
 *
 * Pure: no database access. Amounts arrive in minor units.
 */

'use strict';

const moment = require('moment-timezone');
const sectionCatalog = require('./reportSectionCatalog');

const IST = 'Asia/Kolkata';
const SECTION_ROW_LIMIT = 200;
/** Must match reportSections.service TICKET_EDGES_MAJOR (major units, 1-2-5 steps). */
const TICKET_EDGES = [2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6, 1e7, 2e7, 5e7, 1e8];
const TICKET_TOP_BAND = TICKET_EDGES.length;
const STATUS_ORDER = ['CREATED', 'INIT', 'INPROGRESS', 'PENDING', 'CAPTURED', 'FAIL', 'FAILED', 'DROPED', 'REFUND_PENDING', 'PARTIAL_REFUNDED', 'REFUNDED'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** Monday first; dow is 1 = Sunday .. 7 = Saturday. */
const WEEK_ORDER = [2, 3, 4, 5, 6, 7, 1];
const NO_REASON_LABEL = 'No reason recorded';
const NO_DATA_TEXT = 'No transactions match the selected filters.';

// ── Formatting (report-sections.util.ts) ────────────────────────────────────

const esc = (value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// The new dirham sign (U+20C3) has no glyph in the server's fonts, so AED and other codes print as text.
const CURRENCY_SYMBOLS = { INR: '₹', USD: '$', EUR: '€', GBP: '£' };

function formatMoney(minorUnits, currency) {
    const value = (Number(minorUnits) || 0) / 100;
    const code = String(currency ?? '').toUpperCase();
    const locale = code === 'INR' ? 'en-IN' : 'en-US';
    return `${CURRENCY_SYMBOLS[code] ?? code} ${value.toLocaleString(locale, { maximumFractionDigits: 2 })}`.trim();
}

const pct = (value) => `${(Number(value) || 0).toFixed(0)}%`;
const ratePct = (part, whole) => (whole ? (part / whole) * 100 : 0);
const formatCount = (v) => (Number(v) || 0).toLocaleString('en-IN');
const sumField = (rows, field) => (rows || []).reduce((n, r) => n + (Number(r[field]) || 0), 0);

const methodKey = (type) => String(type ?? '').trim().replace(/\s+/g, ' ').toUpperCase() || 'OTHER';
const METHOD_LABELS = { 'CARD': 'Card', 'POINTS + CARD': 'Card+Points', 'POINTS': 'Points', 'EMI': 'EMI', 'POINT_TO_POINT': 'Point to Point' };
const methodLabel = (type) => METHOD_LABELS[methodKey(type)] ?? type;

const shortAmount = (n) => (n >= 1e6 ? `${n / 1e6}M` : n >= 1e3 ? `${n / 1e3}K` : String(n));

function bandLabel(band, currency) {
    if (band <= 0) return `under ${currency} ${shortAmount(TICKET_EDGES[0])}`;
    if (band >= TICKET_TOP_BAND) return `${currency} ${shortAmount(TICKET_EDGES[TICKET_TOP_BAND - 1])}+`;
    return `${currency} ${shortAmount(TICKET_EDGES[band - 1])} – ${shortAmount(TICKET_EDGES[band])}`;
}

/** Statuses present in the data, in funnel order: one column each in every breakdown table. */
function statusColumns(byStatus) {
    const present = new Set((byStatus || []).map((r) => String(r.status ?? 'UNKNOWN')));
    const rank = (st) => { const i = STATUS_ORDER.indexOf(st); return i < 0 ? STATUS_ORDER.length : i; };
    return [...present].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function sumStatusCounts(rows) {
    const out = {};
    for (const r of rows || []) for (const [st, n] of Object.entries(r.statusCounts || {})) out[st] = (out[st] || 0) + n;
    return out;
}

// ── HTML building blocks ────────────────────────────────────────────────────

const col = (label, num = false) => ({ label, num });
const muted = (text) => `<p class="rs-muted">${esc(text)}</p>`;
const note = (text) => `<p class="rs-note">${esc(text)}</p>`;
const summaryLine = (parts) => `<p class="rs-summary">${parts.filter(Boolean).join(' · ')}</p>`;
const strong = (text) => `<strong>${esc(text)}</strong>`;

/** >=70 good, >=40 mid, else bad. */
const rateTone = (rate) => (rate >= 70 ? 'good' : rate >= 40 ? 'mid' : 'bad');
const rateSpan = (rate) => `<span class="rs-rate rs-rate--${rateTone(rate)}">${esc(pct(rate))} success</span>`;

function tableFontSize(columnCount) {
    if (columnCount <= 8) return 9;
    if (columnCount <= 14) return 7.5;
    if (columnCount <= 24) return 6.5;
    return 5.5;
}

/**
 * A table of text cells. Rows past SECTION_ROW_LIMIT are cut (with a note); `totalRow` is always shown.
 * @param {Array<{label: string, num: boolean}>} columns
 * @param {string[][]} rows
 */
function table(columns, rows, { totalRow = null, emptyText = 'No rows for this section' } = {}) {
    const cell = (value, i) => `<td${columns[i]?.num ? ' class="num"' : ''}>${esc(value)}</td>`;
    const line = (cells, cls = '') => `<tr${cls}>${cells.map(cell).join('')}</tr>`;
    const shown = rows.slice(0, SECTION_ROW_LIMIT);
    const body = shown.length
        ? shown.map((r) => line(r)).join('') + (totalRow ? line(totalRow, ' class="rs-total"') : '')
        : `<tr><td colspan="${columns.length}" class="empty">${esc(emptyText)}</td></tr>`;
    const cut = rows.length > SECTION_ROW_LIMIT
        ? note(`Showing the first ${formatCount(SECTION_ROW_LIMIT)} of ${formatCount(rows.length)} rows.`)
        : '';
    const head = columns.map((c) => `<th${c.num ? ' class="num"' : ''}>${esc(c.label)}</th>`).join('');
    return `${cut}<table class="rs-table" style="font-size:${tableFontSize(columns.length)}px">
      <thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function statCards(stats) {
    return `<div class="rs-stats">${stats.map((s) => `
      <div class="rs-stat${s.tone ? ` rs-stat--${s.tone}` : ''}">
        <span class="rs-stat__label">${esc(s.label)}</span>
        <span class="rs-stat__value">${esc(s.value)}</span>
        <span class="rs-stat__note">${esc(s.note)}</span>
      </div>`).join('')}</div>`;
}

// ── Key insights (report-sections.util.ts#buildInsights) ────────────────────

function previousPeriodLabel(p) {
    const from = moment(p.fromDate).tz(IST);
    const to = moment(p.toDate).tz(IST);
    const days = from.isSame(to, 'day') ? from.format('D MMM') : `${from.format('D MMM')} – ${to.format('D MMM')}`;
    return p.partial ? `${days}, until ${to.format('HH:mm')}` : days;
}

function comparisonPhrase(p) {
    if (!p.partial) return 'the previous period';
    const oneDay = moment(p.fromDate).tz(IST).isSame(moment(p.toDate).tz(IST), 'day');
    return oneDay
        ? `the same time yesterday (until ${moment(p.toDate).tz(IST).format('HH:mm')})`
        : `the same point in the previous period (${previousPeriodLabel(p)})`;
}

function comparisonInsights(d) {
    const k = d.kpi;
    const p = d.previousKpi;
    if (!k || !p) return [];
    if (!p.total) {
        return [{ tone: 'info', title: 'No previous-period data', detail: 'Nothing was recorded in the period before this one, so there is no comparison.' }];
    }
    const phrase = comparisonPhrase(p);
    const out = [];
    const diff = (k.successRate ?? 0) - (p.successRate ?? 0);
    if (Math.abs(diff) >= 1) {
        const up = diff > 0;
        out.push({
            tone: up ? 'good' : 'bad',
            title: `Success rate ${up ? 'up' : 'down'} ${Math.abs(diff).toFixed(1)} pts`,
            detail: `${pct(k.successRate)} now vs ${pct(p.successRate)} at ${phrase}.`,
        });
    }
    const volChange = ((k.total - p.total) / p.total) * 100;
    if (Math.abs(volChange) >= 10) {
        out.push({
            tone: 'info',
            title: `Volume ${volChange > 0 ? 'up' : 'down'} ${Math.abs(volChange).toFixed(0)}%`,
            detail: `${formatCount(k.total)} transactions vs ${formatCount(p.total)} at ${phrase}.`,
        });
    }
    return out;
}

function failureInsights(d) {
    const out = [];
    const reasons = d.byFailureReason || [];
    if (reasons.length) {
        const byMsg = new Map();
        for (const r of reasons) byMsg.set(r.message || 'Unknown', (byMsg.get(r.message || 'Unknown') || 0) + r.count);
        const [msg, cnt] = [...byMsg.entries()].sort((a, b) => b[1] - a[1])[0];
        out.push({
            tone: 'bad', title: 'Most common failure',
            detail: `"${msg}" — ${formatCount(cnt)} transactions (${pct(ratePct(cnt, sumField(reasons, 'count')))} of all recorded failure reasons).`,
        });
    }
    const unexplained = sumField(d.failedWithoutReason, 'count');
    if (unexplained > 0) {
        out.push({
            tone: 'warn', title: `${formatCount(unexplained)} failures have no reason recorded`,
            detail: `${pct(ratePct(unexplained, d.kpi?.failed ?? 0))} of failed transactions carry no failure reason — listed as "${NO_REASON_LABEL}" under Failure Funnel.`,
        });
    }
    return out;
}

function weakestAcquirerInsight(d) {
    const total = d.kpi?.total ?? 0;
    const minVolume = Math.max(20, Math.round(total * 0.01));
    const weakest = [...(d.byAcquirer || [])]
        .filter((r) => r.count >= minVolume)
        .sort((a, b) => a.successRate - b.successRate || b.count - a.count)[0];
    if (!weakest || weakest.successRate >= 70) return [];
    return [{
        tone: 'warn', title: 'Lowest-performing acquirer',
        detail: `${weakest.name || weakest.code || 'N/A'} (${weakest.currency}) — ${pct(weakest.successRate)} success on ${formatCount(weakest.count)} transactions.`,
    }];
}

function peakInsight(d) {
    const points = d.trend?.points || [];
    if (points.length <= 1) return [];
    const hourly = d.trend?.granularity === 'hour';
    const peak = points.reduce((best, pt) => (pt.count > best.count ? pt : best), points[0]);
    const label = hourly
        ? `${peak.bucket.slice(11, 16)}–${String((Number(peak.bucket.slice(11, 13)) + 1) % 24).padStart(2, '0')}:00`
        : moment(peak.bucket, 'YYYY-MM-DD').format('D MMM');
    return [{
        tone: 'info', title: `Busiest ${hourly ? 'hour' : 'day'}: ${label}`,
        detail: `${formatCount(peak.count)} transactions, ${pct(ratePct(peak.capturedCount, peak.count))} success.`,
    }];
}

function emiInsight(d) {
    const emi = (d.byPaymentType || []).filter((r) => methodKey(r.type) === 'EMI');
    const attempted = sumField(emi, 'count');
    if (attempted <= 0 || sumField(emi, 'capturedCount') > 0) return [];
    return [{
        tone: 'bad', title: 'No EMI payment was captured',
        detail: `${formatCount(attempted)} EMI payments were attempted and none went through. The acquirer routing for EMI may need review.`,
    }];
}

function growingFailureInsight(d) {
    const p = d.previousKpi;
    if (!p || !d.previousFailureReasons) return [];
    const prev = new Map(d.previousFailureReasons.map((r) => [r.message, r.count]));
    const now = new Map();
    for (const r of d.byFailureReason || []) now.set(r.message, (now.get(r.message) || 0) + r.count);
    let best = null;
    for (const [msg, n] of now) {
        const before = prev.get(msg) || 0;
        if (n >= 5 && (before === 0 || n >= 1.25 * before) && (!best || n - before > best.n - best.before)) best = { msg, n, before };
    }
    if (!best) return [];
    return [{
        tone: 'warn', title: best.before === 0 ? 'A new failure reason appeared' : 'A failure reason is growing',
        detail: `"${best.msg}" — ${formatCount(best.n)} now vs ${formatCount(best.before)} at ${comparisonPhrase(p)}.`,
    }];
}

function currencyMoveInsight(d) {
    const p = d.previousKpi;
    if (!p || !d.previousByCurrency) return [];
    const prev = new Map(d.previousByCurrency.map((r) => [r.currency, r]));
    let best = null;
    for (const c of d.byCurrency || []) {
        const before = prev.get(c.currency);
        if (!before?.capturedAmount) continue;
        if (Math.max(c.capturedCount, before.capturedCount) < 20) continue;
        const change = ((c.capturedAmount - before.capturedAmount) / before.capturedAmount) * 100;
        if (Math.abs(change) >= 15 && (!best || Math.abs(change) > Math.abs(best.change))) {
            best = { cur: c.currency, change, now: c.capturedAmount, before: before.capturedAmount };
        }
    }
    if (!best) return [];
    const up = best.change > 0;
    return [{
        tone: up ? 'good' : 'bad',
        title: `${best.cur} money captured ${up ? 'up' : 'down'} ${Math.abs(best.change).toFixed(0)}%`,
        detail: `${formatMoney(best.now, best.cur)} now vs ${formatMoney(best.before, best.cur)} at ${comparisonPhrase(p)}.`,
    }];
}

function customerInsight(d) {
    const cu = d.customers;
    if (!cu?.onlyFailed) return [];
    return [{
        tone: 'bad', title: `${formatCount(cu.onlyFailed)} customers only ever had a FAIL`,
        detail: `They tried to pay but never succeeded in this period (${pct(ratePct(cu.onlyFailed, cu.withFailure ?? 0))} of customers who hit a failure).`,
    }];
}

/** Plain-language highlights from the loaded numbers. Empty when there is nothing to say. */
function buildInsights(d) {
    if (!d.kpi?.total) return [];
    return [
        ...comparisonInsights(d),
        ...failureInsights(d),
        ...weakestAcquirerInsight(d),
        ...peakInsight(d),
        ...emiInsight(d),
        ...growingFailureInsight(d),
        ...currencyMoveInsight(d),
        ...customerInsight(d),
    ];
}

function renderInsights(d) {
    const list = buildInsights(d);
    if (!list.length) return muted('Nothing notable stood out for this range.');
    return `<ul class="rs-insights">${list.map((ins) => `
      <li class="rs-insight rs-insight--${ins.tone}">
        <span class="rs-insight__title">${esc(ins.title)}</span>
        <span class="rs-insight__detail">${esc(ins.detail)}</span>
      </li>`).join('')}</ul>`;
}

// ── Transaction trend ───────────────────────────────────────────────────────

/** The API returns only buckets that had transactions; fill every bucket in the range (up to now) with zeros. */
function fillTrendGaps(points, granularity, fromDate, toDate) {
    if (!fromDate || !toDate) return points;
    const unit = granularity === 'hour' ? 'hour' : 'day';
    const fmt = unit === 'hour' ? 'YYYY-MM-DD HH:00' : 'YYYY-MM-DD';
    const nowIst = moment().tz(IST);
    const start = moment(fromDate).tz(IST).startOf(unit);
    const endRaw = moment(toDate).tz(IST);
    const end = (endRaw.isAfter(nowIst) ? nowIst : endRaw).startOf(unit);
    const byBucket = new Map(points.map((p) => [p.bucket, p]));
    const out = [];
    for (const m = start.clone(); !m.isAfter(end) && out.length < 1500; m.add(1, unit)) {
        const key = m.format(fmt);
        out.push(byBucket.get(key) ?? { bucket: key, count: 0, capturedCount: 0, failedCount: 0 });
    }
    const seen = new Set(out.map((o) => o.bucket));
    points.forEach((p) => { if (!seen.has(p.bucket)) out.push(p); });
    return out.sort((a, b) => a.bucket.localeCompare(b.bucket));
}

function renderTrend(d) {
    const hourly = d.trend?.granularity === 'hour';
    const points = d.trend ? fillTrendGaps(d.trend.points || [], d.trend.granularity, d.filters?.fromDate, d.filters?.toDate) : [];
    if (!points.length) return muted('No trend data for this range.');

    const label = (bucket) => (hourly
        ? moment(bucket, 'YYYY-MM-DD HH:mm').format('D MMM, HH:00')
        : moment(bucket, 'YYYY-MM-DD').format('ddd, D MMM YYYY'));
    const rows = points.map((p) => [
        label(p.bucket),
        formatCount(p.count),
        formatCount(p.capturedCount),
        formatCount(p.failedCount),
        formatCount(p.count - p.capturedCount - p.failedCount),
        p.count ? pct(ratePct(p.capturedCount, p.count)) : '-',
    ]);
    const total = sumField(points, 'count');
    const captured = sumField(points, 'capturedCount');
    const failed = sumField(points, 'failedCount');
    return table(
        [col(hourly ? 'Hour' : 'Day'), col('Transactions', true), col('Captured', true), col('FAIL', true), col('Other', true), col('Success', true)],
        rows,
        { totalRow: ['Total', formatCount(total), formatCount(captured), formatCount(failed), formatCount(total - captured - failed), pct(ratePct(captured, total))] },
    );
}

// ── When payments happen (heatmap) ──────────────────────────────────────────

/** Weekdays the range covers: all seven for a week or more, otherwise just the days in it. */
function coveredWeekdays(filters) {
    if (!filters?.fromDate || !filters?.toDate) return WEEK_ORDER;
    const from = moment(filters.fromDate).tz(IST).startOf('day');
    const to = moment(filters.toDate).tz(IST).startOf('day');
    if (to.diff(from, 'days') >= 6) return WEEK_ORDER;
    const days = new Set();
    for (const m = from.clone(); !m.isAfter(to); m.add(1, 'day')) days.add(m.day() + 1);
    return WEEK_ORDER.filter((dow) => days.has(dow));
}

const slot = (h) => `${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00`;

function heatCallouts(rows, profile) {
    const all = rows.flatMap((r) => r.cells.map((c) => ({ ...c, day: WEEKDAYS[r.dow - 1] })));
    const busy = all.filter((c) => c.count > 0);
    if (!busy.length) return [];
    const out = [];

    const busiest = busy.reduce((b, c) => (c.count > b.count ? c : b), busy[0]);
    out.push({ tone: 'info', title: 'Busiest hour', detail: `${busiest.day} ${slot(busiest.hour)} · ${formatCount(busiest.count)} transactions` });

    let bestRun = { start: 0, len: 0 };
    for (let h = 0, start = 0, len = 0; h < 24; h++) {
        if (profile[h] === 0) {
            if (len === 0) start = h;
            len++;
            if (len > bestRun.len) bestRun = { start, len };
        } else len = 0;
    }
    if (bestRun.len >= 2) {
        out.push({
            tone: 'info', title: 'Quiet hours',
            detail: `No transactions between ${String(bestRun.start).padStart(2, '0')}:00 and ${String(bestRun.start + bestRun.len).padStart(2, '0')}:00`,
        });
    }

    const avg = busy.reduce((n, c) => n + c.count, 0) / busy.length;
    const reliable = busy.filter((c) => c.count >= Math.max(5, avg * 0.5));
    if (reliable.length >= 2) {
        const best = reliable.reduce((b, c) => (c.rate > b.rate ? c : b), reliable[0]);
        const worst = reliable.reduce((b, c) => (c.rate < b.rate ? c : b), reliable[0]);
        if (best !== worst) {
            out.push({ tone: 'good', title: 'Most reliable hour', detail: `${best.day} ${slot(best.hour)} · ${pct(best.rate)} success` });
            out.push({ tone: 'bad', title: 'Least reliable hour', detail: `${worst.day} ${slot(worst.hour)} · ${pct(worst.rate)} success on ${formatCount(worst.count)}` });
        }
    }
    return out;
}

function renderHeatmap(d) {
    const cells = d.heatmap || [];
    const days = coveredWeekdays(d.filters);
    if (!cells.length || !days.length) return muted('No activity to map for this range.');

    const byKey = new Map(cells.map((c) => [`${c.dow}-${c.hour}`, c]));
    const maxCount = Math.max(1, ...cells.map((c) => c.count));
    const rows = days.map((dow) => {
        const hours = Array.from({ length: 24 }, (_, hour) => {
            const c = byKey.get(`${dow}-${hour}`);
            const count = c?.count ?? 0;
            const captured = c?.capturedCount ?? 0;
            const level = count / maxCount;
            return {
                hour, count, captured, failed: c?.failedCount ?? 0, rate: ratePct(captured, count),
                // -1 = no traffic, 1..5 = darker (the on-screen "Volume" view).
                step: count === 0 ? -1 : Math.min(5, Math.max(1, Math.ceil(level * 5))),
            };
        });
        const total = hours.reduce((n, h) => n + h.count, 0);
        const captured = hours.reduce((n, h) => n + h.captured, 0);
        return { dow, label: WEEKDAYS[dow - 1].slice(0, 3), cells: hours, total, rate: ratePct(captured, total) };
    });
    const profile = Array.from({ length: 24 }, (_, hour) => rows.reduce((n, r) => n + r.cells[hour].count, 0));

    const head = `<tr><th></th>${Array.from({ length: 24 }, (_, h) => `<th>${h}</th>`).join('')}<th class="num">Total</th><th class="num">Success</th></tr>`;
    const body = rows.map((r) => `<tr><th class="rs-heat__day">${esc(r.label)}</th>${r.cells
        .map((c) => `<td class="rs-heat__cell" data-step="${c.step}">${c.count ? esc(formatCount(c.count)) : ''}</td>`)
        .join('')}<td class="num">${esc(formatCount(r.total))}</td><td class="num">${esc(pct(r.rate))}</td></tr>`).join('');
    const callouts = heatCallouts(rows, profile);

    return `<p class="rs-summary">Transactions per weekday and hour (IST). Darker cells had more transactions.</p>
      <table class="rs-heat"><thead>${head}</thead><tbody>${body}</tbody></table>
      ${callouts.length ? `<ul class="rs-callouts">${callouts.map((c) => `
        <li class="rs-callout rs-callout--${c.tone}">
          <span class="rs-callout__title">${esc(c.title)}</span>
          <span class="rs-callout__detail">${esc(c.detail)}</span>
        </li>`).join('')}</ul>` : ''}`;
}

// ── Breakdown tables ────────────────────────────────────────────────────────

function statusHelpers(d) {
    const statuses = statusColumns(d.byStatus);
    return {
        columns: statuses.map((st) => col(st, true)),
        cells: (row) => statuses.map((st) => formatCount(row.statusCounts?.[st])),
    };
}

function renderCurrency(d) {
    const st = statusHelpers(d);
    const rows = (d.byCurrency || []).map((c) => [
        c.currency,
        `${formatCount(c.count)} (${formatMoney(c.amount, c.currency)} attempted)`,
        ...st.cells(c),
        pct(ratePct(c.capturedCount, c.count)),
        formatMoney(c.capturedAmount, c.currency),
        formatMoney(c.failedAmount, c.currency),
        formatMoney(c.refundedValue ?? c.refundedAmount, c.currency),
        formatMoney(c.capturedCount ? c.capturedAmount / c.capturedCount : 0, c.currency),
    ]);
    return table([
        col('Currency'), col('Transactions', true), ...st.columns, col('Success', true),
        col('Captured amount', true), col('FAIL amount', true), col('Refund value', true), col('Avg ticket', true),
    ], rows);
}

function renderAcquirer(d) {
    const st = statusHelpers(d);
    const list = [...(d.byAcquirer || [])].sort((a, b) => b.count - a.count);
    const total = sumField(list, 'count');
    const captured = sumField(list, 'capturedCount');
    const rows = list.map((r) => [
        r.name || r.code || 'N/A',
        r.currency || 'N/A',
        formatCount(r.count),
        pct(ratePct(r.count, total)),
        ...st.cells(r),
        pct(ratePct(r.capturedCount, r.count)),
        formatMoney(r.capturedAmount, r.currency),
    ]);
    return summaryLine([
        `${strong(String(new Set(list.map((r) => r.label)).size))} acquirers`,
        `${strong(formatCount(total))} transactions`,
        rateSpan(ratePct(captured, total)),
    ]) + table([
        col('Acquirer'), col('Currency'), col('Transactions', true), col('Share of all', true),
        ...st.columns, col('Success', true), col('Captured amount', true),
    ], rows);
}

function renderPayment(d) {
    const st = statusHelpers(d);
    const all = d.byPaymentType || [];
    const total = sumField(all, 'count');
    const captured = sumField(all, 'capturedCount');
    const byType = new Map();
    for (const r of all) byType.set(r.type || 'Other', (byType.get(r.type || 'Other') || 0) + r.capturedCount);
    const mix = [...byType.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);

    const rows = [...all].sort((a, b) => b.count - a.count).map((r) => [
        r.type || 'Other',
        r.currency || 'N/A',
        formatCount(r.count),
        pct(ratePct(r.count, total)),
        ...st.cells(r),
        pct(ratePct(r.capturedCount, r.count)),
        formatMoney(r.capturedAmount, r.currency),
    ]);
    // Amounts never add across currencies, so the total row carries counts only.
    const totalRow = ['All payment types', '-', formatCount(total), '100%', ...st.cells({ statusCounts: sumStatusCounts(all) }), pct(ratePct(captured, total)), '-'];

    return summaryLine([
        `${strong(String(byType.size))} payment types`,
        `${strong(formatCount(total))} transactions`,
        rateSpan(ratePct(captured, total)),
    ])
        + (mix.length ? `<p class="rs-summary">Captured payment mix: ${mix.map(([type, n]) => `${esc(type)} ${strong(pct(ratePct(n, captured)))}`).join(' · ')}</p>` : '')
        + table([
            col('Payment type'), col('Currency'), col('Transactions', true), col('Share of all', true),
            ...st.columns, col('Success', true), col('Captured amount', true),
        ], rows, { totalRow: rows.length ? totalRow : null });
}

function renderFailure(d) {
    const prev = d.previousFailureReasons ? new Map(d.previousFailureReasons.map((r) => [r.message, r.count])) : null;
    const list = [
        ...(d.byFailureReason || []).map((r) => ({ ...r, noReason: false })),
        ...(d.failedWithoutReason || []).map((r) => ({
            message: NO_REASON_LABEL, code: null, source: null, step: null, currency: r.currency, count: r.count, amount: r.amount, noReason: true,
        })),
    ].sort((a, b) => b.count - a.count);
    const total = sumField(list, 'count');

    const vsPrevious = (r) => {
        if (!prev || r.noReason) return '-';
        const before = prev.get(r.message) || 0;
        if (!before) return 'New';
        const change = ((r.count - before) / before) * 100;
        return Math.abs(change) < 0.5 ? 'Flat' : `${change > 0 ? '+' : '-'}${Math.abs(change).toFixed(Math.abs(change) < 10 ? 1 : 0)}%`;
    };

    const rows = list.map((r) => [
        r.message || 'Unknown',
        r.noReason ? '-' : ([r.code ? `Code ${r.code}` : null, r.source, r.step].filter(Boolean).join(' · ') || '-'),
        r.currency || 'N/A',
        formatCount(r.count),
        pct(ratePct(r.count, total)),
        formatMoney(r.amount, r.currency),
        ...(prev ? [vsPrevious(r)] : []),
    ]);
    return table([
        col('Reason'), col('Where it failed'), col('Currency'), col('Transactions', true),
        col('Share of failures', true), col('Amount', true), ...(prev ? [col('vs previous', true)] : []),
    ], rows, { emptyText: 'No failed transactions' });
}

function renderJourney(d) {
    const j = d.journey;
    if (!j?.total) return muted('No order journey data for this range.');

    const captured = j.outcomes.filter((o) => o.group === 'captured').reduce((n, o) => n + o.count, 0);
    const steps = [
        ['Orders Created', 'Every order in the selected range', j.total, j.total, ''],
        ['Payment Initiated', 'The customer started paying — an acquirer was assigned', j.started, j.total, 'did not start paying'],
        ['Sent to Acquirer', 'The payment reached the bank — it has an acquirer transaction id', j.sent, j.started, 'never reached the bank'],
        ['Captured', 'The bank confirmed — status CAPTURED', captured, j.sent, 'not captured'],
    ].map(([title, hint, count, previous, dropLabel], i) => [
        `${i + 1}. ${title}`,
        hint,
        formatCount(count),
        pct(ratePct(count, j.total)),
        i > 0 && previous - count > 0 ? `−${formatCount(previous - count)} ${dropLabel}` : '-',
    ]);

    const notes = [];
    if (j.total - j.sent > 0) notes.push(`${formatCount(j.total - j.sent)} of ${formatCount(j.total)} orders never reached the bank (no acquirer transaction id).`);
    const failed = j.outcomes.filter((o) => o.group === 'failed');
    const failedTotal = failed.reduce((n, o) => n + o.count, 0);
    if (failedTotal > 0) {
        const rejected = failed.reduce((n, o) => n + o.sent, 0);
        notes.push(`${formatCount(rejected)} of ${formatCount(failedTotal)} failed orders were rejected by the bank; ${formatCount(failedTotal - rejected)} failed before reaching it.`);
    }
    const open = j.outcomes.filter((o) => o.group === 'pending' || o.group === 'inProgress').reduce((n, o) => n + o.count, 0);
    if (open > 0) notes.push(`${formatCount(open)} orders are still PENDING or INPROGRESS and may yet change.`);

    const meaning = {
        captured: 'Payment collected', refunded: 'Collected, then refunded', partialRefunded: 'Collected, part refunded',
        failed: 'Declined or errored', cancelled: 'Customer left or it expired', created: 'Customer has not paid yet',
        inProgress: 'Still being processed', pending: 'Waiting for the bank', other: 'Other status',
    };
    const withShare = (n, whole) => `${formatCount(n)} (${pct(ratePct(n, whole))})`;
    const outcomeRows = j.outcomes.map((o) => [
        o.status, meaning[o.group] ?? meaning.other,
        withShare(o.count, j.total), withShare(o.started, o.count), withShare(o.sent, o.count), withShare(o.count - o.sent, o.count),
    ]);

    return table([col('Step'), col('What it means'), col('Orders', true), col('Share', true), col('Drop-off')], steps)
        + notes.map(note).join('')
        + table([
            col('Status'), col('Meaning'), col('Orders', true), col('Payment Initiated', true), col('Sent to Acquirer', true), col('Not sent to Acquirer', true),
        ], outcomeRows, {
            totalRow: ['Total orders', '', withShare(j.total, j.total), withShare(j.started, j.total), withShare(j.sent, j.total), withShare(j.total - j.sent, j.total)],
        });
}

/** One block per currency: stats, takeaways and the band table. */
function renderTicketCurrency(allBands, currency) {
    const bands = allBands.filter((b) => b.currency === currency).sort((a, b) => a.band - b.band);
    if (!bands.length) return '';

    const total = sumField(bands, 'count');
    const captured = sumField(bands, 'capturedCount');
    const capturedAmount = sumField(bands, 'capturedAmount');
    const biggest = Math.max(...bands.map((b) => b.maxAmount));

    // Keep empty bands between the smallest and largest so gaps read as gaps.
    const byBand = new Map(bands.map((b) => [b.band, b]));
    const lo = bands[0].band;
    const hi = bands[bands.length - 1].band;
    const filled = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i).map((band) =>
        byBand.get(band) ?? { currency, band, count: 0, capturedCount: 0, failedCount: 0, amount: 0, capturedAmount: 0, maxAmount: 0 });

    let running = 0;
    const median = filled.find((b) => (running += b.count) >= total / 2) ?? filled[0];
    const common = filled.reduce((b, c) => (c.count > b.count ? c : b), filled[0]);
    const richest = filled.reduce((b, c) => (c.capturedAmount > b.capturedAmount ? c : b), filled[0]);
    const overall = ratePct(captured, total);
    const weakest = filled
        .filter((b) => b.count >= Math.max(5, total * 0.05) && ratePct(b.capturedCount, b.count) <= overall - 10)
        .sort((a, b) => ratePct(a.capturedCount, a.count) - ratePct(b.capturedCount, b.count))[0];

    const takeaway = [`The most common amount is ${bandLabel(common.band, currency)} (${pct(ratePct(common.count, total))} of payments).`];
    if (richest.band !== common.band && capturedAmount && richest.capturedAmount / capturedAmount >= 0.2) {
        takeaway.push(`Most money comes from ${bandLabel(richest.band, currency)} payments — ${pct(ratePct(richest.capturedAmount, capturedAmount))} of the captured value.`);
    }
    if (weakest) {
        takeaway.push(`${bandLabel(weakest.band, currency)} payments succeed only ${pct(ratePct(weakest.capturedCount, weakest.count))} of the time, against ${pct(overall)} overall.`);
    }

    const rows = filled.map((b) => [
        bandLabel(b.band, currency),
        b.count ? `${formatCount(b.count)} (${pct(ratePct(b.count, total))})` : 'No payments',
        formatCount(b.capturedCount),
        formatCount(b.failedCount),
        formatCount(b.count - b.capturedCount - b.failedCount),
        b.count ? pct(ratePct(b.capturedCount, b.count)) : '-',
        b.capturedAmount ? `${formatMoney(b.capturedAmount, currency)} (${pct(ratePct(b.capturedAmount, capturedAmount))})` : '-',
    ]);

    return `<h3 class="rs-subtitle">${esc(currency)}</h3>`
        + statCards([
            { label: 'Average paid amount', value: formatMoney(captured ? capturedAmount / captured : 0, currency), note: `across ${formatCount(captured)} captured payments` },
            { label: 'Typical payment', value: bandLabel(median.band, currency), note: 'half of all payments are smaller, half larger' },
            { label: 'Largest payment', value: formatMoney(biggest, currency), note: 'single highest amount attempted' },
            { label: 'Success rate', value: pct(overall), note: `${formatCount(captured)} of ${formatCount(total)} payments captured` },
        ])
        + takeaway.map(note).join('')
        + table([
            col('Payment amount'), col('Payments', true), col('Captured', true), col('FAIL', true),
            col('Pending / other', true), col('Success', true), col('Captured value', true),
        ], rows);
}

function renderTicket(d) {
    const bands = d.ticketBands || [];
    const currencies = [...new Set(bands.map((b) => b.currency).filter((c) => /^[A-Z]{3}$/.test(c)))].sort();
    const blocks = currencies.map((cur) => renderTicketCurrency(bands, cur)).filter(Boolean);
    return blocks.length ? blocks.join('') : muted('No ticket-size data for this range.');
}

function renderTerminalCurrency(allRows, currency) {
    const rows = allRows.filter((r) => r.currency === currency);
    const byTerminal = new Map();
    for (const r of rows) {
        const t = byTerminal.get(r.terminal) ?? { attempted: 0, captured: 0, amount: 0, mix: new Map() };
        t.attempted += r.attempted;
        t.captured += r.captured;
        t.amount += r.capturedAmount;
        if (r.captured > 0) t.mix.set(r.method, (t.mix.get(r.method) || 0) + r.captured);
        byTerminal.set(r.terminal, t);
    }
    const list = [...byTerminal.entries()].sort((a, b) => b[1].attempted - a[1].attempted);
    const mixText = (mix, captured) =>
        [...mix.entries()].sort((a, b) => b[1] - a[1]).map(([m, n]) => `${methodLabel(m)} ${pct(ratePct(n, captured))}`).join(' · ') || '-';

    const grandMix = new Map();
    let attempted = 0;
    let captured = 0;
    let amount = 0;
    for (const [, t] of list) {
        attempted += t.attempted;
        captured += t.captured;
        amount += t.amount;
        t.mix.forEach((n, m) => grandMix.set(m, (grandMix.get(m) || 0) + n));
    }

    const body = list.map(([name, t], i) => [
        String(i + 1), name, formatCount(t.attempted), formatCount(t.captured),
        formatMoney(t.amount, currency), `${ratePct(t.captured, t.attempted).toFixed(1)}%`, mixText(t.mix, t.captured),
    ]);
    const totalRow = [
        '', `Grand total (${list.length} terminals, ${list.filter(([, t]) => t.attempted > 0).length} active)`,
        formatCount(attempted), formatCount(captured), formatMoney(amount, currency),
        `${ratePct(captured, attempted).toFixed(1)}%`, mixText(grandMix, captured),
    ];
    return `<h3 class="rs-subtitle">${esc(currency)}</h3>`
        + table([
            col('#'), col('Terminal'), col('Attempted', true), col('Captured', true),
            col(`${currency} captured`, true), col('Capture rate', true), col('Captured payment mix'),
        ], body, { totalRow });
}

function renderTerminal(d) {
    const rows = d.terminalSettlement || [];
    const currencies = [...new Set(rows.map((r) => r.currency))].sort();
    return currencies.length
        ? currencies.map((cur) => renderTerminalCurrency(rows, cur)).join('')
        : muted('No terminal settlement data for this range.');
}

function renderScheme(d) {
    const st = statusHelpers(d);
    const list = [...(d.byCardScheme || [])].sort((a, b) => b.count - a.count);
    const total = sumField(list, 'count');
    const captured = sumField(list, 'capturedCount');
    const noBin = d.counts?.noBinData ?? 0;
    const rows = list.map((r) => [
        String(r.scheme || 'Unknown').toUpperCase(), r.cardType || 'Unspecified', formatCount(r.count),
        pct(ratePct(r.count, total)), ...st.cells(r), pct(ratePct(r.capturedCount, r.count)),
    ]);
    return summaryLine([
        `${strong(formatCount(total))} card transactions`,
        rateSpan(ratePct(captured, total)),
        noBin ? `${strong(formatCount(noBin))} without BIN data` : '',
    ]) + table([
        col('Network'), col('Card type'), col('Transactions', true), col('Share of card transactions', true), ...st.columns, col('Success', true),
    ], rows, {
        totalRow: list.length ? ['All networks', '', formatCount(total), '100%', ...st.cells({ statusCounts: sumStatusCounts(list) }), pct(ratePct(captured, total))] : null,
    });
}

function renderBin(d) {
    const st = statusHelpers(d);
    const list = d.byCardBin || [];
    const rows = list.map((r) => [
        r.bin != null ? String(r.bin) : 'N/A',
        r.description || '-',
        [r.scheme, [r.cardType, r.type].filter(Boolean).join(' · ')].filter(Boolean).join(' — ') || '-',
        r.currency || 'N/A',
        formatCount(r.count),
        ...st.cells(r),
        pct(ratePct(r.capturedCount, r.count)),
        formatMoney(r.amount, r.currency),
    ]);
    return summaryLine([
        `${strong(formatCount(new Set(list.map((r) => r.bin)).size))} unique BINs`,
        `${strong(formatCount(list.length))} rows`,
    ]) + table([
        col('BIN'), col('Issuer / product'), col('Network · type'), col('Currency'), col('Transactions', true),
        ...st.columns, col('Success', true), col('Amount', true),
    ], rows);
}

function renderCustomers(d) {
    const cu = d.customers;
    const total = cu?.customers ?? 0;
    if (!cu || !total) return muted('No customer data for this range.');

    const of = (v, whole) => pct(whole ? (v / whole) * 100 : 0);
    const paying = cu.payingCustomers ?? 0;
    const recovered = cu.failedThenPaid ?? 0;
    const lost = cu.onlyFailed ?? 0;
    const hitFailure = cu.withFailure ?? 0;

    const kpis = [
        { label: 'Unique customers', value: formatCount(total), note: `${((cu.transactions ?? 0) / total).toFixed(1)} transactions each on average` },
        { label: 'Paid successfully', value: of(paying, total), note: `${formatCount(paying)} customers had at least one captured payment`, tone: 'good' },
        { label: 'Came back', value: of(cu.repeat ?? 0, total), note: `${formatCount(cu.repeat)} customers made more than one transaction` },
        hitFailure
            ? { label: 'Recovered after a FAIL', value: of(recovered, hitFailure), note: `${formatCount(recovered)} of ${formatCount(hitFailure)} customers who hit a FAIL still paid`, tone: recovered >= lost ? 'good' : 'bad' }
            : { label: 'Recovered after a FAIL', value: '—', note: 'No customer hit a FAIL' },
    ];
    const outcomes = [
        ['Paid first time', 'Captured, never had a FAIL', paying - recovered],
        ['Paid after a FAIL', 'FAIL at least once, then captured', recovered],
        ['Only FAIL', 'Tried but never paid — likely lost', lost],
        ['No final result', 'Only created, pending or cancelled', Math.max(0, total - paying - lost)],
    ].map(([label, detail, count]) => [label, detail, formatCount(count), pct(ratePct(count, total))]);
    const bands = [
        ['1 transaction', cu.band1 ?? 0],
        ['2–3 transactions', cu.band2to3 ?? 0],
        ['4–9 transactions', cu.band4to9 ?? 0],
        ['10+ transactions', cu.band10plus ?? 0],
    ].map(([label, count]) => [label, formatCount(count), pct(ratePct(count, total))]);

    return statCards(kpis)
        + `<h3 class="rs-subtitle">Outcomes</h3>`
        + table([col('Outcome'), col('Meaning'), col('Customers', true), col('Share', true)], outcomes)
        + `<h3 class="rs-subtitle">Transactions per customer</h3>`
        + table([col('Transactions'), col('Customers', true), col('Share', true)], bands)
        + (cu.withoutEmail ? note(`${formatCount(cu.withoutEmail)} transactions had no customer email and are not counted here.`) : '');
}

// ── Entry point ─────────────────────────────────────────────────────────────

const RENDERERS = {
    insights: renderInsights,
    trend: renderTrend,
    heatmap: renderHeatmap,
    currency: renderCurrency,
    terminal: renderTerminal,
    acquirer: renderAcquirer,
    payment: renderPayment,
    failure: renderFailure,
    journey: renderJourney,
    ticket: renderTicket,
    scheme: renderScheme,
    bin: renderBin,
    customers: renderCustomers,
};

/** Loaded, but no transactions in range (report-sections.component.ts#isEmpty). */
function isEmpty(d) {
    if (d.kpi) return d.kpi.total === 0;
    return (d.journey?.total ?? d.heatmap?.length ?? d.ticketBands?.length ?? d.terminalSettlement?.length ?? 0) === 0;
}

/**
 * HTML for the selected section templates, one <section> each, in the order given.
 * @param {Object|null} data - reportSections.service#getSections result; null when it could not be loaded
 * @param {Array<{ name: string, section: string }>} items - the section templates
 * @returns {string}
 */
function renderSectionsHtml(data, items) {
    return (items || [])
        .filter((item) => sectionCatalog.hasSection(item.section))
        .map((item) => {
            const title = item.name || sectionCatalog.getSection(item.section).label;
            let body;
            if (!data) body = muted('This section could not be loaded for this report.');
            else if (isEmpty(data)) body = muted(NO_DATA_TEXT);
            else body = RENDERERS[item.section](data);
            return `
      <section class="rs-section" data-section="${esc(item.section)}">
        <h2>${esc(title)}</h2>
        ${body}
      </section>`;
        })
        .join('');
}

/** Styles for the section blocks, added to the PDF page's <style>. */
const SECTION_CSS = `
  .rs-section h2 { margin-bottom: 8px; }
  .rs-muted { font-size: 10px; color: #505050; margin: 6px 0; }
  .rs-summary { font-size: 10px; margin: 4px 0 8px; }
  .rs-note { font-size: 9px; margin: 6px 0; padding: 4px 8px; background: #eaf1fb; border-left: 3px solid #1a5fbe; }
  .rs-subtitle { font-size: 11px; margin: 12px 0 6px; }
  .rs-rate { font-weight: 600; }
  .rs-rate--good { color: #16a34a; } .rs-rate--mid { color: #c77700; } .rs-rate--bad { color: #dc2626; }
  .rs-table { margin-bottom: 10px; }
  .rs-table th.num, .rs-table td.num, .rs-heat th.num, .rs-heat td.num { text-align: right; }
  .rs-table tr.rs-total td { font-weight: 600; background: #eaf1fb !important; }
  .rs-insights, .rs-callouts { list-style: none; margin: 0; padding: 0; }
  .rs-insight, .rs-callout { page-break-inside: avoid; margin: 0 0 6px; padding: 6px 10px; border-left: 4px solid #1a5fbe; background: #f8f8f8; }
  .rs-insight--good, .rs-callout--good { border-left-color: #16a34a; }
  .rs-insight--bad, .rs-callout--bad { border-left-color: #dc2626; }
  .rs-insight--warn { border-left-color: #c77700; }
  .rs-insight__title, .rs-callout__title { display: block; font-size: 10px; font-weight: 600; }
  .rs-insight__detail, .rs-callout__detail { display: block; font-size: 9px; color: #505050; margin-top: 2px; }
  .rs-stats { display: flex; gap: 8px; margin: 6px 0 8px; page-break-inside: avoid; }
  .rs-stat { flex: 1; border: 1px solid #e3e3e3; border-radius: 4px; padding: 6px 8px; }
  .rs-stat__label { display: block; font-size: 8px; color: #505050; text-transform: uppercase; }
  .rs-stat__value { display: block; font-size: 13px; font-weight: 600; margin: 2px 0; }
  .rs-stat--good .rs-stat__value { color: #16a34a; } .rs-stat--bad .rs-stat__value { color: #dc2626; }
  .rs-stat__note { display: block; font-size: 8px; color: #505050; }
  .rs-heat { width: 100%; border-collapse: separate; border-spacing: 2px; table-layout: fixed; font-size: 6.5px; margin-bottom: 10px; page-break-inside: avoid; }
  .rs-heat thead th { background: none; color: #505050; font-weight: 600; text-align: center; padding: 1px; }
  .rs-heat th.rs-heat__day { width: 26px; text-align: left; color: #0d1b2a; background: none; font-weight: 600; padding: 0 2px; }
  .rs-heat thead th:first-child { width: 26px; }
  .rs-heat thead th:nth-last-child(-n+2) { width: 34px; }
  .rs-heat td { border: none; padding: 3px 0; text-align: center; background: #eaf1fb; }
  .rs-heat tbody tr:nth-child(even) td { background: #eaf1fb; }
  .rs-heat td.num { background: none !important; padding: 3px 2px; font-size: 7px; }
  .rs-heat td.rs-heat__cell[data-step="-1"] { background: #f3f3f3 !important; }
  .rs-heat td.rs-heat__cell[data-step="1"] { background: #c9dcf5 !important; }
  .rs-heat td.rs-heat__cell[data-step="2"] { background: #9dbfec !important; }
  .rs-heat td.rs-heat__cell[data-step="3"] { background: #6a9de0 !important; color: #fff; }
  .rs-heat td.rs-heat__cell[data-step="4"] { background: #3b7ad0 !important; color: #fff; }
  .rs-heat td.rs-heat__cell[data-step="5"] { background: #1a5fbe !important; color: #fff; }
`;

module.exports = { renderSectionsHtml, buildInsights, fillTrendGaps, SECTION_CSS, SECTION_ROW_LIMIT };
