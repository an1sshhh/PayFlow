/**
 * Report Sections Service
 *
 * Data for the dashboard-section templates of the Payment Transaction Report (Key insights,
 * Transaction trend, Currency summary ...). The numbers are computed over the orders matching the
 * SAME filters the report page is showing (the Transactions page filter shape), using the
 * dashboard's own aggregation building blocks (base.controller#dashboardPipelines), so a section
 * here agrees with the dashboard for the same orders.
 *
 * Only the sections asked for are computed. Amounts are in minor units; the client divides by 100.
 */

'use strict';

const moment = require('moment-timezone');
const sectionCatalog = require('./reportSectionCatalog');
const { txExportFilters } = require('./transactionsExport.service');

// Lazy: base.controller is a large module that pulls in most of the app.
const dash = () => require('../controllers/base.controller').dashboardPipelines;

// Sections served by the dashboard's main facets (one pass over the orders, three parallel aggregations).
const MAIN_FACET_SECTIONS = new Set(['insights', 'trend', 'currency', 'acquirer', 'payment', 'failure', 'scheme', 'customers']);

// Ticket-size band edges in major units (1-2-5 steps): band b = number of edges <= amount.
const TICKET_EDGES_MAJOR = [2, 5, 10, 20, 50, 100, 200, 500, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6, 1e7, 2e7, 5e7, 1e8];
const TICKET_EDGES_MINOR = TICKET_EDGES_MAJOR.map((e) => e * 100);

const STATUS_LABEL = { $cond: [{ $in: [{ $ifNull: ['$status', ''] }, ['']] }, 'UNKNOWN', '$status'] };
const HAS_VALUE = (field) => ({ $ne: [{ $ifNull: [field, ''] }, ''] });

function dateRange(createdAt) {
  const start = createdAt?.$gte instanceof Date ? createdAt.$gte : null;
  const end = createdAt?.$lte instanceof Date ? createdAt.$lte : null;
  return start && end ? { start, end } : null;
}

async function mainSections(match, granularity, wantsBins) {
  const d = dash();
  const trendFormat = granularity === 'hour' ? '%Y-%m-%d %H:00' : '%Y-%m-%d';
  await d.dashRegisterStatuses(match);
  const facets = (await d.dashMainFacet(match, trendFormat))[0] || {};
  const countOf = (key) => facets[key]?.[0]?.n || 0;

  return {
    kpi: d.dashKpiSection(d.dashStripId(facets.kpiCounts?.[0], d.DASH_EMPTY_KPI)),
    counts: d.dashCountsSection(countOf),
    failedWithoutReason: (facets.failedWithoutReason || []).map((r) => ({ currency: r._id, count: r.count, amount: r.amount })),
    customers: { ...d.dashStripId(facets.customerStats?.[0], {}), withoutEmail: countOf('noCustomerEmail') },
    ...d.dashBreakdownSections(facets),
    ...d.dashFailureAndCardSections({ ...facets, byCardBin: wantsBins ? facets.byCardBin : [] }),
    trend: d.dashTrendSection(facets, granularity),
  };
}

async function cardBins(match) {
  const d = dash();
  const rows = await d.dashByCardBin(match);
  return d.dashFailureAndCardSections({ byCardBin: rows }).byCardBin;
}

/** Previous period of equal length (cut at the same time of day when the range runs into today). */
async function previousPeriod(match, range) {
  const d = dash();
  const { prevStart, prevEnd, isPartial } = d.dashPreviousPeriod(range.start, range.end, new Date());
  const prevMatch = { ...match, createdAt: { $gte: prevStart, $lte: prevEnd } };

  const [kpiRows, byCurrency, reasons] = await Promise.all([
    d.dashPreviousKpi(match, prevStart, prevEnd),
    d.dashAggregate([
      { $match: prevMatch },
      d.dashGroupBy(d.dashCurrency, {
        count: { $sum: 1 },
        capturedCount: d.dashSumIf(d.DASH_IS_CAPTURED),
        capturedAmount: d.dashSumIf(d.DASH_IS_CAPTURED, '$amount'),
      }),
    ]),
    d.dashAggregate([
      { $match: { ...prevMatch, 'failure_reason.message': { $exists: true, $nin: [null, ''] } } },
      d.dashGroupBy('$failure_reason.message', { count: { $sum: 1 } }),
    ]),
  ]);

  const kpi = d.dashStripId(kpiRows?.[0], d.DASH_EMPTY_KPI);
  return {
    previousKpi: {
      ...kpi,
      successRate: d.dashRate(kpi.captured, kpi.total),
      fromDate: prevStart,
      toDate: prevEnd,
      partial: isPartial,
    },
    previousByCurrency: byCurrency.map((r) => ({
      currency: r._id, count: r.count, capturedCount: r.capturedCount, capturedAmount: r.capturedAmount,
    })),
    previousFailureReasons: reasons.map((r) => ({ message: r._id, count: r.count })),
  };
}

/** Weekday x hour (IST) counts. dow: 1 = Sunday .. 7 = Saturday. */
async function heatmap(match) {
  const d = dash();
  const rows = await d.dashAggregate([
    { $match: match },
    d.dashGroupBy(
      { dow: { $dayOfWeek: { date: '$createdAt', timezone: d.timezone } }, hour: { $hour: { date: '$createdAt', timezone: d.timezone } } },
      { count: { $sum: 1 }, capturedCount: d.dashSumIf(d.DASH_IS_CAPTURED), failedCount: d.dashSumIf(d.DASH_IS_FAILED) },
    ),
  ]);
  return rows.map((r) => ({ dow: r._id.dow, hour: r._id.hour, count: r.count, capturedCount: r.capturedCount, failedCount: r.failedCount }));
}

/** Order -> payment funnel. started = an acquirer was assigned; sent = the bank returned a transaction id. */
async function journey(match) {
  const d = dash();
  const rows = await d.dashAggregate([
    { $match: match },
    d.dashGroupBy(STATUS_LABEL, {
      count: { $sum: 1 },
      started: d.dashSumIf(HAS_VALUE('$acquirer_id')),
      sent: d.dashSumIf(HAS_VALUE('$acquirer_transaction_id')),
    }),
    { $sort: { count: -1 } },
  ]);

  const groups = d.DASH_STATUS_GROUPS;
  const groupOf = (status) => {
    if (status === 'PARTIAL_REFUNDED') return 'partialRefunded';
    return Object.keys(groups).find((g) => groups[g].includes(status)) || 'other';
  };
  const outcomes = rows.map((r) => ({ status: r._id, group: groupOf(r._id), count: r.count, started: r.started, sent: r.sent }));
  return {
    total: outcomes.reduce((n, o) => n + o.count, 0),
    started: outcomes.reduce((n, o) => n + o.started, 0),
    sent: outcomes.reduce((n, o) => n + o.sent, 0),
    outcomes,
  };
}

/** Payments grouped by amount range, per currency. */
async function ticketBands(match) {
  const d = dash();
  const rows = await d.dashAggregate([
    { $match: match },
    d.dashGroupBy({
      currency: d.dashCurrency,
      band: { $size: { $filter: { input: TICKET_EDGES_MINOR, as: 'edge', cond: { $lte: ['$$edge', { $ifNull: ['$amount', 0] }] } } } },
    }, {
      count: { $sum: 1 },
      capturedCount: d.dashSumIf(d.DASH_IS_CAPTURED),
      failedCount: d.dashSumIf(d.DASH_IS_FAILED),
      amount: { $sum: '$amount' },
      capturedAmount: d.dashSumIf(d.DASH_IS_CAPTURED, '$amount'),
      maxAmount: { $max: '$amount' },
    }),
  ]);
  return rows.map((r) => ({ currency: r._id.currency, band: r._id.band, ...stripId(r) }));
}

/** Attempted / captured per terminal and payment method, per currency. */
async function terminalSettlement(match) {
  const d = dash();
  const rows = await d.dashAggregate([
    { $match: match },
    d.dashGroupBy({ apiKey: '$api_key', method: d.DASH_PAYMENT_TYPE_EXPR, currency: d.dashCurrency }, {
      attempted: { $sum: 1 },
      captured: d.dashSumIf(d.DASH_IS_CAPTURED),
      capturedAmount: d.dashSumIf(d.DASH_IS_CAPTURED, '$amount'),
    }),
    { $lookup: { from: 'terminals', localField: '_id.apiKey', foreignField: 'api_key', as: 'terminalData' } },
    d.dashGroupBy({
      terminal: { $ifNull: [{ $arrayElemAt: ['$terminalData.name', 0] }, 'Unassigned'] },
      currency: '$_id.currency',
      method: '$_id.method',
    }, {
      attempted: { $sum: '$attempted' },
      captured: { $sum: '$captured' },
      capturedAmount: { $sum: '$capturedAmount' },
    }),
  ]);
  return rows.map((r) => ({
    terminal: r._id.terminal, currency: r._id.currency, method: r._id.method,
    attempted: r.attempted, captured: r.captured, capturedAmount: r.capturedAmount,
  }));
}

function stripId(row) {
  const { _id, ...rest } = row;
  return rest;
}

/**
 * @param {Object} bodyFilters - the Transactions page filter shape (what /base/filter takes)
 * @param {string[]} sectionIds - section ids from reportSectionCatalog
 */
async function getSections(bodyFilters, sectionIds) {
  const ids = [...new Set((Array.isArray(sectionIds) ? sectionIds : []).filter((id) => sectionCatalog.hasSection(id)))];
  const match = txExportFilters(bodyFilters);
  const range = dateRange(match.createdAt);
  const granularity = range && range.end.getTime() - range.start.getTime() <= 24 * 3600 * 1000 ? 'hour' : 'day';

  const jobs = {};
  if (ids.some((id) => MAIN_FACET_SECTIONS.has(id))) jobs.main = mainSections(match, granularity, false);
  if (ids.includes('bin')) jobs.byCardBin = cardBins(match);
  if (ids.includes('insights') && range) jobs.previous = previousPeriod(match, range);
  if (ids.includes('heatmap')) jobs.heatmap = heatmap(match);
  if (ids.includes('journey')) jobs.journey = journey(match);
  if (ids.includes('ticket')) jobs.ticketBands = ticketBands(match);
  if (ids.includes('terminal')) jobs.terminalSettlement = terminalSettlement(match);

  const keys = Object.keys(jobs);
  const settled = await Promise.all(keys.map((k) => jobs[k]));
  const byKey = Object.fromEntries(keys.map((k, i) => [k, settled[i]]));

  return {
    sections: ids,
    generatedAt: new Date(),
    filters: { fromDate: range?.start ?? null, toDate: range?.end ?? null, granularity },
    ...(byKey.main || {}),
    ...(byKey.previous || {}),
    ...(byKey.byCardBin ? { byCardBin: byKey.byCardBin } : {}),
    ...(byKey.heatmap ? { heatmap: byKey.heatmap } : {}),
    ...(byKey.journey ? { journey: byKey.journey } : {}),
    ...(byKey.ticketBands ? { ticketBands: byKey.ticketBands } : {}),
    ...(byKey.terminalSettlement ? { terminalSettlement: byKey.terminalSettlement } : {}),
  };
}

module.exports = { getSections, TICKET_EDGES_MAJOR };
