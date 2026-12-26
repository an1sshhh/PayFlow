const BaseReport = require('../base-report');
const Order = require('../../../models/order_model');
const Terminal = require('../../../models/terminals');
const mongoose = require('mongoose');
const moment = require('moment-timezone');

const TZ = 'Asia/Calcutta';

const SUCCESS_STATUSES  = ['CAPTURED', 'ISSETTLED', 'REFUNDED', 'PARTIAL_REFUNDED'];
const REFUND_STATUSES   = ['REFUNDED', 'PARTIAL_REFUNDED'];
const FAIL_STATUSES     = ['FAIL'];
const PENDING_STATUSES  = ['PENDING', 'INPROGRESS', 'IN_PROGRESS'];
const DROPPED_STATUSES  = ['DROPED', 'DROPPED'];
const CANCEL_STATUSES   = ['CANCELLED', 'CANCEL'];

const toMajor = (minor) => Math.round(((minor || 0) / 100) * 100) / 100;

class SummaryReport extends BaseReport {
  constructor() {
    super({ reportType: 'summary', dataSource: 'order_model' });
  }

  validateFilters(filters) {
    if (filters.from_date && isNaN(new Date(filters.from_date).getTime())) {
      throw new Error('Invalid from_date format');
    }
    if (filters.to_date && isNaN(new Date(filters.to_date).getTime())) {
      throw new Error('Invalid to_date format');
    }
    if (filters.merchant_id && !mongoose.Types.ObjectId.isValid(filters.merchant_id)) {
      throw new Error('Invalid merchant_id');
    }
    return true;
  }

  _buildDateRange(from_date, to_date) {
    const start = from_date
      ? moment.tz(from_date, TZ).startOf('day').toDate()
      : moment.tz(TZ).startOf('day').toDate();
    const end = to_date
      ? moment.tz(to_date, TZ).endOf('day').toDate()
      : moment.tz(TZ).endOf('day').toDate();
    return { start, end };
  }

  _buildBaseMatch(filters) {
    const { from_date, to_date, merchant_id, status, terminal_id, curr_code, acquirer_name } = filters;
    const { start, end } = this._buildDateRange(from_date, to_date);

    const match = { createdAt: { $gte: start, $lte: end } };

    if (merchant_id && mongoose.Types.ObjectId.isValid(merchant_id)) {
      match['merchant.id'] = new mongoose.Types.ObjectId(merchant_id);
    }
    if (status && status !== '') {
      match.status = status;
    }
    if (terminal_id && terminal_id !== '') {
      match.api_key = terminal_id;
    }
    if (curr_code && curr_code !== '') {
      match.curr_code = curr_code;
    }
    if (acquirer_name && acquirer_name !== '') {
      match.acquirer_name = acquirer_name;
    }
    return match;
  }

  async fetchData(filters) {
    const baseMatch = this._buildBaseMatch(filters);

    const pipeline = [
      { $match: baseMatch },
      {
        $facet: {
          // ── KPI: overall totals ──────────────────────────────────────────
          overall: [
            {
              $group: {
                _id: '$curr_code',
                totalCount:    { $sum: 1 },
                totalAmount:   { $sum: { $ifNull: ['$amount', 0] } },
                capturedCount: { $sum: { $cond: [{ $in: ['$status', SUCCESS_STATUSES] }, 1, 0] } },
                capturedAmount:{ $sum: { $cond: [{ $in: ['$status', SUCCESS_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                failedCount:   { $sum: { $cond: [{ $in: ['$status', FAIL_STATUSES] }, 1, 0] } },
                failedAmount:  { $sum: { $cond: [{ $in: ['$status', FAIL_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                droppedCount:  { $sum: { $cond: [{ $in: ['$status', DROPPED_STATUSES] }, 1, 0] } },
                droppedAmount: { $sum: { $cond: [{ $in: ['$status', DROPPED_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                refundCount:   { $sum: { $cond: [{ $in: ['$status', REFUND_STATUSES] }, 1, 0] } },
                refundAmount:  { $sum: { $cond: [{ $in: ['$status', REFUND_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } }
              }
            }
          ],

          // ── Status summary ───────────────────────────────────────────────
          status_summary: [
            {
              $group: {
                _id: '$curr_code',
                total:              { $sum: 1 },
                totalAmount:        { $sum: { $ifNull: ['$amount', 0] } },
                capturedCount:      { $sum: { $cond: [{ $in: ['$status', SUCCESS_STATUSES] }, 1, 0] } },
                capturedAmount:     { $sum: { $cond: [{ $in: ['$status', SUCCESS_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                failedCount:        { $sum: { $cond: [{ $in: ['$status', FAIL_STATUSES] }, 1, 0] } },
                failedAmount:       { $sum: { $cond: [{ $in: ['$status', FAIL_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                pendingCount:       { $sum: { $cond: [{ $in: ['$status', PENDING_STATUSES] }, 1, 0] } },
                pendingAmount:      { $sum: { $cond: [{ $in: ['$status', PENDING_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                droppedCount:       { $sum: { $cond: [{ $in: ['$status', DROPPED_STATUSES] }, 1, 0] } },
                droppedAmount:      { $sum: { $cond: [{ $in: ['$status', DROPPED_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                cancelledCount:     { $sum: { $cond: [{ $in: ['$status', CANCEL_STATUSES] }, 1, 0] } },
                cancelledAmount:    { $sum: { $cond: [{ $in: ['$status', CANCEL_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                refundCount:        { $sum: { $cond: [{ $in: ['$status', REFUND_STATUSES] }, 1, 0] } },
                refundAmount:       { $sum: { $cond: [{ $in: ['$status', REFUND_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } },
                createdCount:       { $sum: { $cond: [{ $eq: ['$status', 'CREATED'] }, 1, 0] } },
                createdAmount:      { $sum: { $cond: [{ $eq: ['$status', 'CREATED'] }, { $ifNull: ['$amount', 0] }, 0] } }
              }
            }
          ],

          // ── Collections over time ────────────────────────────────────────
          collections_over_time: [
            { $match: { status: { $in: SUCCESS_STATUSES } } },
            {
              $group: {
                _id: {
                  date:     { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TZ } },
                  currency: '$curr_code'
                },
                totalAmount: { $sum: { $ifNull: ['$amount', 0] } },
                count:       { $sum: 1 }
              }
            },
            { $sort: { '_id.date': 1 } }
          ],

          // ── Status distribution (donut) ──────────────────────────────────
          status_distribution: [
            {
              $group: {
                _id:   '$status',
                count: { $sum: 1 }
              }
            }
          ],

          // ── Acquirer distribution ────────────────────────────────────────
          acquirer_distribution: [
            {
              $group: {
                _id: {
                  $cond: [
                    {
                      $or: [
                        { $eq: ['$acquirer_name', null] },
                        { $eq: ['$acquirer_name', ''] },
                        { $not: [{ $ifNull: ['$acquirer_name', false] }] }
                      ]
                    },
                    'Not Assigned',
                    '$acquirer_name'
                  ]
                },
                count: { $sum: 1 }
              }
            },
            { $sort: { count: -1 } }
          ],

          // ── Currency distribution ────────────────────────────────────────
          currency_distribution: [
            {
              $group: {
                _id:   { $ifNull: ['$curr_code', 'Unknown'] },
                count: { $sum: 1 }
              }
            },
            { $sort: { count: -1 } }
          ],

          // ── Payment type distribution ────────────────────────────────────
          payment_type_distribution: [
            {
              $group: {
                _id:   {
                  $cond: [
                    { $or: [{ $eq: ['$payment_type', null] }, { $eq: ['$payment_type', ''] }, { $eq: ['$payment_type', 'unknown'] }] },
                    'Unknown',
                    '$payment_type'
                  ]
                },
                count: { $sum: 1 }
              }
            },
            { $sort: { count: -1 } }
          ],

          // ── Terminal-wise summary ────────────────────────────────────────
          terminal_summary: [
            {
              $group: {
                _id:           { $ifNull: ['$api_key', 'Unknown'] },
                total:         { $sum: 1 },
                captured:      { $sum: { $cond: [{ $in: ['$status', SUCCESS_STATUSES] }, 1, 0] } },
                totalAmount:   { $sum: { $ifNull: ['$amount', 0] } },
                capturedAmount:{ $sum: { $cond: [{ $in: ['$status', SUCCESS_STATUSES] }, { $ifNull: ['$amount', 0] }, 0] } }
              }
            },
            { $sort: { total: -1 } }
          ],

          // ── Card BIN & type-wise summary ─────────────────────────────────
          card_bin_summary: [
            { $match: { status: { $in: SUCCESS_STATUSES }, 'payment_method_details.mask_card_number': { $exists: true, $ne: null, $ne: '' } } },
            {
              $group: {
                _id: {
                  bin:       {
                    $let: {
                      vars: { masked: '$payment_method_details.mask_card_number' },
                      in:   { $arrayElemAt: [{ $split: ['$$masked', '*'] }, 0] }
                    }
                  },
                  card_type: {
                    $cond: [
                      { $or: [
                        { $eq: [{ $ifNull: ['$payment_method_details.card_type', ''] }, ''] },
                        { $eq: ['$payment_method_details.card_type', null] }
                      ]},
                      'Unknown',
                      '$payment_method_details.card_type'
                    ]
                  }
                },
                count:  { $sum: 1 },
                amount: { $sum: { $ifNull: ['$amount', 0] } }
              }
            },
            { $sort: { count: -1 } },
            { $limit: 20 }
          ],

          // ── Failure reasons ──────────────────────────────────────────────
          failure_reasons: [
            { $match: { status: { $in: FAIL_STATUSES } } },
            {
              $addFields: {
                reasonLabel: {
                  $let: {
                    vars: {
                      r: {
                        $ifNull: [
                          '$failure_reason.message',
                          { $ifNull: ['$supplier_message', { $ifNull: ['$message', 'Unknown'] }] }
                        ]
                      }
                    },
                    in: {
                      $cond: [
                        { $eq: [{ $strLenCP: { $trim: { input: { $toString: '$$r' } } } }, 0] },
                        'Unknown',
                        { $toLower: { $trim: { input: { $toString: '$$r' } } } }
                      ]
                    }
                  }
                }
              }
            },
            { $group: { _id: '$reasonLabel', count: { $sum: 1 } } },
            { $sort: { count: -1, _id: 1 } },
            { $limit: 11 }   // fetch 11 so we can cap to 10 + Other
          ],

          // ── Funnel: Authorized (has acquirer_transaction_id) ─────────────
          funnel_authorized: [
            {
              $match: {
                acquirer_transaction_id: { $exists: true, $nin: [null, ''] }
              }
            },
            { $count: 'count' }
          ],

          // ── Funnel: Captured (status === 'CAPTURED') ─────────────────────
          funnel_captured: [
            { $match: { status: 'CAPTURED' } },
            { $count: 'count' }
          ]
        }
      }
    ];

    const [raw] = await Order.aggregate(pipeline);

    // Fetch terminal names from the terminals collection for the api_keys found
    const apiKeys = (raw.terminal_summary || [])
      .map(t => t._id)
      .filter(k => k && k !== 'Unknown');

    const terminalDocs = apiKeys.length
      ? await Terminal.find({ api_key: { $in: apiKeys } }, { api_key: 1, name: 1 }).lean()
      : [];

    const terminalNameMap = terminalDocs.reduce((m, t) => {
      if (t.api_key) m[t.api_key] = t.name || t.api_key;
      return m;
    }, {});

    return {
      records: this._transform(raw, filters, terminalNameMap),
      totalCount: 0,
      filters
    };
  }

  _transform(raw, filters, terminalNameMap = {}) {
    // ── Helpers ────────────────────────────────────────────────────────────
    const kpi = (raw.overall || []).map(g => ({
      currency:       g._id || 'Unknown',
      totalTxns:      g.totalCount,
      capturedTxns:   g.capturedCount,
      failedTxns:     g.failedCount   || 0,
      droppedTxns:    g.droppedCount  || 0,
      refundTxns:     g.refundCount   || 0,
      successRate:    g.totalCount > 0 ? Math.round((g.capturedCount / g.totalCount) * 10000) / 100 : 0,
      totalAmount:    toMajor(g.totalAmount),
      capturedAmount: toMajor(g.capturedAmount),
      failedAmount:   toMajor(g.failedAmount),
      droppedAmount:  toMajor(g.droppedAmount),
      refundAmount:   toMajor(g.refundAmount)
    }));

    // ── Status summary ─────────────────────────────────────────────────────
    const statusSummary = (raw.status_summary || []).map(g => {
      const total = g.total || 0;
      const cap   = g.capturedCount || 0;
      return {
        currency:        g._id || 'Unknown',
        total:           total,
        totalAmount:     toMajor(g.totalAmount),
        captured:        cap,
        capturedAmount:  toMajor(g.capturedAmount),
        failed:          g.failedCount   || 0,
        failedAmount:    toMajor(g.failedAmount),
        pending:         g.pendingCount  || 0,
        pendingAmount:   toMajor(g.pendingAmount),
        dropped:         g.droppedCount  || 0,
        droppedAmount:   toMajor(g.droppedAmount),
        cancelled:       g.cancelledCount || 0,
        cancelledAmount: toMajor(g.cancelledAmount),
        refund:          g.refundCount   || 0,
        refundAmount:    toMajor(g.refundAmount),
        created:         g.createdCount  || 0,
        createdAmount:   toMajor(g.createdAmount),
        successRate:     total > 0 ? Math.round((cap / total) * 10000) / 100 : 0
      };
    });

    // ── Collections over time ──────────────────────────────────────────────
    const cotMap = {};
    (raw.collections_over_time || []).forEach(item => {
      const { date, currency } = item._id;
      if (!cotMap[currency]) cotMap[currency] = {};
      cotMap[currency][date] = toMajor(item.totalAmount);
    });

    // Fill missing dates with 0
    const { start, end } = this._buildDateRange(filters.from_date, filters.to_date);
    const allDates = [];
    const cur = moment.tz(start, TZ).startOf('day');
    const endDay = moment.tz(end, TZ).startOf('day');
    while (cur.isSameOrBefore(endDay)) {
      allDates.push(cur.format('YYYY-MM-DD'));
      cur.add(1, 'day');
    }

    const collectionsOverTime = Object.keys(cotMap).length
      ? Object.keys(cotMap).map(currency => ({
          currency,
          series: allDates.map(d => ({ date: d, amount: cotMap[currency][d] || 0 }))
        }))
      : [];

    // ── Distributions ──────────────────────────────────────────────────────
    const total = kpi.reduce((s, k) => s + k.totalTxns, 0);

    /**
     * Convert a raw count array to percent items.
     * cap = null  → show ALL items, never add "Other"
     * cap = N     → show top N, group the rest into "Other"
     */
    const toPct = (arr, cap = null) => {
      let items = arr;
      if (cap !== null && arr.length > cap) {
        const top  = arr.slice(0, cap);
        const rest = arr.slice(cap).reduce((s, x) => s + x.count, 0);
        items = rest > 0 ? [...top, { _id: 'Other', count: rest }] : top;
      }
      return items.map(x => ({
        name:    x._id && x._id.trim ? (x._id.trim() || 'Not Assigned') : (x._id || 'Not Assigned'),
        count:   x.count,
        percent: total > 0 ? Math.round((x.count / total) * 1000) / 10 : 0
      }));
    };

    // Status  — show every canonical status, never collapse into "Other"
    const statusDist      = toPct(raw.status_distribution       || [], null);
    // Currency — show all currencies, never collapse into "Other"
    const currencyDist    = toPct(raw.currency_distribution     || [], null);
    // Acquirer — cap at 10; many acquirers are possible so "Other" is meaningful
    const acquirerDist    = toPct(raw.acquirer_distribution     || [], 10);
    // Payment type — cap at 10
    const paymentTypeDist = toPct(raw.payment_type_distribution || [], 10);

    // ── Terminal summary ───────────────────────────────────────────────────
    const terminalSummary = (raw.terminal_summary || []).map(t => ({
      terminal:       t._id,
      terminalName:   terminalNameMap[t._id] || t._id || 'Unknown',
      total:          t.total,
      captured:       t.captured,
      successRate:    t.total > 0 ? Math.round((t.captured / t.total) * 10000) / 100 : 0,
      totalAmount:    toMajor(t.totalAmount),
      capturedAmount: toMajor(t.capturedAmount)
    }));

    // ── Card BIN summary ───────────────────────────────────────────────────
    const cardBinSummary = (raw.card_bin_summary || []).map(c => ({
      bin:      c._id?.bin      || 'Unknown',
      cardType: c._id?.card_type || 'Unknown',
      count:    c.count,
      amount:   toMajor(c.amount)
    }));

    // ── Failure reasons ────────────────────────────────────────────────────
    const failureReasons = (raw.failure_reasons || []).slice(0, 10).map(f => ({
      reason: f._id || 'Unknown',
      count:  f.count
    }));
    // Add "Other" if there are more than 10
    if ((raw.failure_reasons || []).length > 10) {
      const otherCount = raw.failure_reasons.slice(10).reduce((s, x) => s + x.count, 0);
      if (otherCount > 0) failureReasons.push({ reason: 'Other', count: otherCount });
    }

    // ── Funnel ─────────────────────────────────────────────────────────────
    const allTotal    = kpi.reduce((s, k) => s + k.totalTxns, 0);
    // Authorized: orders that reached the acquirer (have acquirer_transaction_id)
    const authorized  = (raw.funnel_authorized  && raw.funnel_authorized[0])  ? raw.funnel_authorized[0].count  : 0;
    // Captured: orders with status === 'CAPTURED'
    const allCaptured = (raw.funnel_captured    && raw.funnel_captured[0])    ? raw.funnel_captured[0].count    : 0;
    const funnel = [
      { stage: 'Initiated',  count: allTotal },
      { stage: 'Authorized', count: authorized },
      { stage: 'Captured',   count: allCaptured }
    ];

    return {
      kpi,
      statusSummary,
      collectionsOverTime,
      allDates,
      distributions: { statusDist, acquirerDist, currencyDist, paymentTypeDist },
      terminalSummary,
      cardBinSummary,
      failureReasons,
      funnel,
      meta: {
        from_date: filters.from_date || moment.tz(TZ).format('YYYY-MM-DD'),
        to_date:   filters.to_date   || moment.tz(TZ).format('YYYY-MM-DD'),
        merchant_name: filters.merchant_name || filters.merchantName || 'All Merchants'
      }
    };
  }

  async formatForExport(records, format) {
    if (format === 'csv') return this._formatCSV(records);
    if (format === 'pdf') return this._formatPDF(records);
    return records;
  }

  _formatCSV(data) {
    const headers = [
      'Currency', 'Total Txns', 'Captured Txns', 'Success Rate %',
      'Total Amount', 'Captured Amount',
      'Failed', 'Failed Amount', 'Pending', 'Pending Amount',
      'Dropped', 'Dropped Amount', 'Cancelled', 'Cancelled Amount',
      'Refund', 'Refund Amount'
    ];
    const rows = (data.statusSummary || []).map(g => [
      g.currency, g.total, g.captured, g.successRate,
      g.totalAmount, g.capturedAmount,
      g.failed, g.failedAmount, g.pending, g.pendingAmount,
      g.dropped, g.droppedAmount, g.cancelled, g.cancelledAmount,
      g.refund, g.refundAmount
    ]);
    return { headers, rows };
  }

  _formatPDF(data) {
    return {
      title:            'Summary Report',
      dateRange:        `${data.meta?.from_date} to ${data.meta?.to_date}`,
      merchantName:     data.meta?.merchant_name || 'All Merchants',
      kpi:              data.kpi             || [],
      statusSummary:    data.statusSummary   || [],
      collectionsOverTime: data.collectionsOverTime || [],
      allDates:         data.allDates        || [],
      distributions:    data.distributions   || {},
      funnel:           data.funnel          || [],
      failureReasons:   data.failureReasons  || [],
      terminalSummary:  data.terminalSummary || [],
      cardBinSummary:   data.cardBinSummary  || []
    };
  }
}

module.exports = SummaryReport;
