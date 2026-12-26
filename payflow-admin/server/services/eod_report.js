// EOD (End-of-Day) Report Service for Admin Panel
// Calculations are kept in lockstep with services/eod_report_email.service.js
// so the admin page and the scheduled PDF always report identical figures.
const config = require('../config');

/**
 * POINT_TO_POINT amount rule, shared by every pipeline in this file.
 *
 * The value is derived from the xlspoints join as:
 *     used * destination.point_aed_ratio
 * That product is ALREADY in AED, whereas every other amount on the order is
 * stored in fils and each consumer divides the aggregated figure by 100. The
 * trailing * 100 keeps PtP on that same single output path, so no caller needs
 * a special case.
 *
 * Defined once because this expression previously appeared in three pipelines
 * and the copies drifted out of sync.
 */
const PTP_POINT_VALUE_EXPR = {
    $multiply: [
        { $ifNull: [{ $arrayElemAt: ['$xlsPoints.used', 0] }, 0] },
        { $ifNull: [{ $arrayElemAt: ['$xlsPoints.destination.point_aed_ratio', 0] }, 0] },
        100
    ]
};

module.exports.getEodReport = async function (req) { //NOSONAR
    try {
        const orders_model = require('../models/order_model');
        const terminal_model = require('../models/terminals');
        const merchant_model = require('../models/merchant');

        const { from_date, to_date } = req.query;

        // Take mid from environment variable (admin panel uses env-level MID)
        const mid = config.enbd_eod_report_mid;
        if (!mid) {
            return { status: false, message: 'ENBD_EOD_REPORT_MID environment variable is not configured' };
        }

        // Resolve merchant _id from mid so we can query all terminals
        const merchantDetails = await merchant_model.findOne({ mid });
        if (!merchantDetails) {
            return { status: false, message: 'Merchant not found for configured ENBD_EOD_REPORT_MID' };
        }
        const merchant_id = merchantDetails._id.toString();

        // Build date filter using local time boundaries (same approach as transactions component).
        // The frontend sends YYYY-MM-DD dates; we build start-of-day and end-of-day in local time
        // then convert to ISO for MongoDB query — this matches how createdAt is stored.
        let startDate, endDate;
        if (from_date) {
            const [y, m, d] = from_date.split('-').map(Number);
            startDate = new Date(y, m - 1, d, 0, 0, 0, 0);
        } else {
            const today = new Date();
            startDate = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0);
        }
        if (to_date) {
            const [y, m, d] = to_date.split('-').map(Number);
            endDate = new Date(y, m - 1, d, 23, 59, 59, 999);
        } else {
            const today = new Date();
            endDate = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999);
        }

        if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
            return { status: false, message: 'Invalid date format. Please provide valid from_date and to_date.' };
        }

        // Per-terminal aggregation. The xlspoints lookup is required so that
        // POINT_TO_POINT amounts come from xlspoints.pointValue (by orderId = order._id)
        // instead of the stale '$amount' stored on the order.
        const pipeline = [
            {
                $match: {
                    createdAt: { $gte: startDate, $lte: endDate },
                    'merchant.mid': mid
                }
            },
            // Join xlspoints so the POINT_TO_POINT amount can be sourced from
            // xlspoints.pointValue (matched by orderId = order._id) instead of prev_amount.
            {
                $lookup: {
                    from: 'xlspoints',
                    localField: '_id',
                    foreignField: 'orderId',
                    as: 'xlsPoints'
                }
            },
            {
                $addFields: {
                    ptpPointValue: PTP_POINT_VALUE_EXPR
                }
            },
            {
                $lookup: {
                    from: 'xlspoints',
                    localField: '_id',
                    foreignField: 'orderId',
                    as: 'xlsPoints'
                }
            },
            {
                $addFields: {
                    ptpPointValue: PTP_POINT_VALUE_EXPR
                }
            },
            {
                $group: {
                    _id: '$api_key',
                    // CASH (CARD)
                    cashAmount:          { $sum: { $cond: [{ $eq: ['$payment_type', 'CARD'] }, '$amount', 0] } },
                    cashTxn:             { $sum: { $cond: [{ $eq: ['$payment_type', 'CARD'] }, 1, 0] } },
                    // Captured-only per-method txn + amount (Payments Breakdown shows captured only)
                    cashCapAmount:       { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'CARD'] }, { $eq: ['$status', 'CAPTURED'] }] }, '$amount', 0] } },
                    cashCapTxn:          { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'CARD'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                    cashRefundAmount:    { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'CARD'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, '$refunded_amount', 0] } },
                    cashRefundTxn:       { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'CARD'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, 1, 0] } },
                    // CASH + Points
                    cashPtsAmount:       { $sum: { $cond: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] }, 0] } },
                    cashPtsTxn:          { $sum: { $cond: [{ $eq: ['$payment_type', 'Points + CARD'] }, 1, 0] } },
                    cashPtsCapAmount:    { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $eq: ['$status', 'CAPTURED'] }] }, { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] }, 0] } },
                    cashPtsCapTxn:       { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                    cashPtsRefundAmount: { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, '$refunded_amount', 0] } },
                    cashPtsRefundTxn:    { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points + CARD'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, 1, 0] } },
                    // Points
                    pointsAmount:        { $sum: { $cond: [{ $eq: ['$payment_type', 'Points'] }, { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] }, 0] } },
                    pointsTxn:           { $sum: { $cond: [{ $eq: ['$payment_type', 'Points'] }, 1, 0] } },
                    pointsCapAmount:     { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points'] }, { $eq: ['$status', 'CAPTURED'] }] }, { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] }, 0] } },
                    pointsCapTxn:        { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                    pointsRefundAmount:  { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, '$refunded_amount', 0] } },
                    pointsRefundTxn:     { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'Points'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, 1, 0] } },
                    // EMI
                    emiAmount:           { $sum: { $cond: [{ $eq: ['$payment_type', 'EMI'] }, '$amount', 0] } },
                    emiTxn:              { $sum: { $cond: [{ $eq: ['$payment_type', 'EMI'] }, 1, 0] } },
                    emiCapAmount:        { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'EMI'] }, { $eq: ['$status', 'CAPTURED'] }] }, '$amount', 0] } },
                    emiCapTxn:           { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'EMI'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                    emiRefundAmount:     { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'EMI'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, '$refunded_amount', 0] } },
                    emiRefundTxn:        { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'EMI'] }, { $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }] }, 1, 0] } },
                    // POINT_TO_POINT
                    ptpAmount:           { $sum: { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, '$ptpPointValue', 0] } },
                    ptpTxn:              { $sum: { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, 1, 0] } },
                    ptpCapAmount:        { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, { $eq: ['$status', 'CAPTURED'] }] }, '$ptpPointValue', 0] } },
                    ptpCapTxn:           { $sum: { $cond: [{ $and: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, { $eq: ['$status', 'CAPTURED'] }] }, 1, 0] } },
                    // Totals for success %
                    totalTxn:            { $sum: 1 },
                    capturedTxn:         { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] } },
                    // Captured total for the terminal card. The POINT_TO_POINT branch is
                    // required: without it PtP falls through to '$amount' (the stale value on
                    // the order) instead of the recalculated xlspoints.pointValue, so the
                    // card's AED Captured disagreed with ptpCapAmount and with totalAmount.
                    capturedAmount:      {
                        $sum: {
                            $cond: [
                                { $eq: ['$status', 'CAPTURED'] },
                                {
                                    $cond: [
                                        { $in: ['$payment_type', ['Points + CARD', 'Points']] },
                                        { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] },
                                        { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, '$ptpPointValue', '$amount'] },
                                    ],
                                },
                                0,
                            ],
                        },
                    },
                }
            }
        ];

        const groupedData = await orders_model.aggregate(pipeline);

        // Build a lookup map from aggregated transaction data keyed by api_key.
        // Use a sentinel key for orders with no api_key so they are not lost.
        const NULL_KEY = '__unassigned__';
        const txnMap = {};
        groupedData.forEach(d => {
            txnMap[d._id ?? NULL_KEY] = d;
        });

        // Fetch ALL terminals belonging to this merchant so TIDs with zero
        // transactions are still shown in the report
        const allTerminals = await terminal_model.find(
            { merchant: merchant_id },
            { api_key: 1, name: 1 }
        ).lean();

        // Track which api_keys are represented by a terminal row
        const coveredApiKeys = new Set(allTerminals.map(t => t.api_key).filter(Boolean));

        // Build table rows — one row per terminal, merging transaction data where present
        const rows = allTerminals.map(t => {
            const d = txnMap[t.api_key] || {};
            const totalAmount = ((d.cashAmount || 0) + (d.cashPtsAmount || 0) + (d.pointsAmount || 0) + (d.emiAmount || 0) + (d.ptpAmount || 0)) / 100;
            const successPercent = (d.totalTxn || 0) > 0 ? +((d.capturedTxn / d.totalTxn) * 100).toFixed(1) : 0;
            return {
                api_key:             t.api_key || '',
                terminal_name:       t.name || t.api_key || 'Unknown',
                cashAmount:          (d.cashAmount          || 0) / 100,
                cashTxn:             d.cashTxn             || 0,
                cashCapAmount:       (d.cashCapAmount       || 0) / 100,
                cashCapTxn:          d.cashCapTxn          || 0,
                cashRefundAmount:    (d.cashRefundAmount     || 0) / 100,
                cashRefundTxn:       d.cashRefundTxn        || 0,
                cashPtsAmount:       (d.cashPtsAmount        || 0) / 100,
                cashPtsTxn:          d.cashPtsTxn           || 0,
                cashPtsCapAmount:    (d.cashPtsCapAmount     || 0) / 100,
                cashPtsCapTxn:       d.cashPtsCapTxn        || 0,
                cashPtsRefundAmount: (d.cashPtsRefundAmount  || 0) / 100,
                cashPtsRefundTxn:    d.cashPtsRefundTxn     || 0,
                pointsAmount:        (d.pointsAmount         || 0) / 100,
                pointsTxn:           d.pointsTxn            || 0,
                pointsCapAmount:     (d.pointsCapAmount      || 0) / 100,
                pointsCapTxn:        d.pointsCapTxn         || 0,
                pointsRefundAmount:  (d.pointsRefundAmount   || 0) / 100,
                pointsRefundTxn:     d.pointsRefundTxn      || 0,
                emiAmount:           (d.emiAmount            || 0) / 100,
                emiTxn:              d.emiTxn               || 0,
                emiCapAmount:        (d.emiCapAmount         || 0) / 100,
                emiCapTxn:           d.emiCapTxn            || 0,
                emiRefundAmount:     (d.emiRefundAmount       || 0) / 100,
                emiRefundTxn:        d.emiRefundTxn          || 0,
                ptpAmount:           (d.ptpAmount            || 0) / 100,
                ptpTxn:              d.ptpTxn               || 0,
                ptpCapAmount:        (d.ptpCapAmount         || 0) / 100,
                ptpCapTxn:           d.ptpCapTxn            || 0,
                totalAmount,
                capturedAmount:      (d.capturedAmount       || 0) / 100,
                successPercent,
                totalTxn:            d.totalTxn             || 0,
                capturedTxn:         d.capturedTxn          || 0
            };
        });

        // Collect any transactions whose api_key was not represented by a known terminal
        // (includes null api_key orders and orders with an orphaned/deleted terminal).
        const unassignedEntries = groupedData.filter(d => !coveredApiKeys.has(d._id));
        if (unassignedEntries.length > 0) {
            const sum = (field) => unassignedEntries.reduce((acc, d) => acc + (d[field] || 0), 0);
            const uTotalTxn   = sum('totalTxn');
            const uCaptured   = sum('capturedTxn');
            rows.push({
                api_key:             '',
                terminal_name:       'Unassigned',
                cashAmount:          sum('cashAmount')          / 100,
                cashTxn:             sum('cashTxn'),
                cashCapAmount:       sum('cashCapAmount')       / 100,
                cashCapTxn:          sum('cashCapTxn'),
                cashRefundAmount:    sum('cashRefundAmount')    / 100,
                cashRefundTxn:       sum('cashRefundTxn'),
                cashPtsAmount:       sum('cashPtsAmount')       / 100,
                cashPtsTxn:          sum('cashPtsTxn'),
                cashPtsCapAmount:    sum('cashPtsCapAmount')    / 100,
                cashPtsCapTxn:       sum('cashPtsCapTxn'),
                cashPtsRefundAmount: sum('cashPtsRefundAmount') / 100,
                cashPtsRefundTxn:    sum('cashPtsRefundTxn'),
                pointsAmount:        sum('pointsAmount')        / 100,
                pointsTxn:           sum('pointsTxn'),
                pointsCapAmount:     sum('pointsCapAmount')     / 100,
                pointsCapTxn:        sum('pointsCapTxn'),
                pointsRefundAmount:  sum('pointsRefundAmount')  / 100,
                pointsRefundTxn:     sum('pointsRefundTxn'),
                emiAmount:           sum('emiAmount')           / 100,
                emiTxn:              sum('emiTxn'),
                emiCapAmount:        sum('emiCapAmount')        / 100,
                emiCapTxn:           sum('emiCapTxn'),
                emiRefundAmount:     sum('emiRefundAmount')     / 100,
                emiRefundTxn:        sum('emiRefundTxn'),
                ptpAmount:           sum('ptpAmount')           / 100,
                ptpTxn:              sum('ptpTxn'),
                ptpCapAmount:        sum('ptpCapAmount')        / 100,
                ptpCapTxn:           sum('ptpCapTxn'),
                totalAmount:         (sum('cashAmount') + sum('cashPtsAmount') + sum('pointsAmount') + sum('emiAmount') + sum('ptpAmount')) / 100,
                capturedAmount:      sum('capturedAmount')      / 100,
                successPercent:      uTotalTxn > 0 ? +((uCaptured / uTotalTxn) * 100).toFixed(1) : 0,
                totalTxn:            uTotalTxn,
                capturedTxn:         uCaptured
            });
        }

        // Summary cards.
        // The xlspoints lookup is required here too: without it POINT_TO_POINT orders
        // fall through to '$amount' (which is 0 for PtP) and both Total Amount and
        // Captured Total Amount come out short. effAmount mirrors the per-terminal and
        // per-payment-method pipelines so all three agree on the same figure.
        const cardPipeline = [
            {
                $match: {
                    createdAt: { $gte: startDate, $lte: endDate },
                    'merchant.mid': mid
                }
            },
            {
                $lookup: {
                    from: 'xlspoints',
                    localField: '_id',
                    foreignField: 'orderId',
                    as: 'xlsPoints'
                }
            },
            {
                $addFields: {
                    ptpPointValue: PTP_POINT_VALUE_EXPR
                }
            },
            {
                $addFields: {
                    effAmount: {
                        $cond: [
                            { $in: ['$payment_type', ['Points + CARD', 'Points']] },
                            { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] },
                            { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, '$ptpPointValue', '$amount'] },
                        ],
                    },
                }
            },
            {
                $group: {
                    _id: null,
                    totalAmount:    { $sum: '$effAmount' },
                    capturedAmount: { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, '$effAmount', 0] } },
                    totalTxn:       { $sum: 1 },
                    capturedTxn:    { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] } },
                    droppedTxn:     { $sum: { $cond: [{ $eq: ['$status', 'DROPED'] }, 1, 0] } },
                    refundedTxn:    { $sum: { $cond: [{ $in: ['$status', ['REFUNDED', 'PARTIAL_REFUNDED']] }, 1, 0] } }
                }
            }
        ];

        const cardStats = await orders_model.aggregate(cardPipeline);
        const s = cardStats[0] || { totalAmount: 0, capturedAmount: 0, totalTxn: 0, capturedTxn: 0, droppedTxn: 0, refundedTxn: 0 };

        // Per-payment-method breakdown for the Payment Method Capture Rate panel.
        // Join xlspoints so POINT_TO_POINT amount comes from xlspoints.pointValue
        // (by orderId = order._id), matching the per-terminal pipeline. The
        // effAmount field resolves each payment type to its correct display amount.
        const pmPipeline = [
            {
                $match: {
                    createdAt: { $gte: startDate, $lte: endDate },
                    'merchant.mid': mid
                }
            },
            // Join xlspoints so the POINT_TO_POINT amount uses xlspoints.pointValue (by orderId = order._id)
            {
                $lookup: {
                    from: 'xlspoints',
                    localField: '_id',
                    foreignField: 'orderId',
                    as: 'xlsPoints'
                }
            },
            {
                $addFields: {
                    ptpPointValue: PTP_POINT_VALUE_EXPR
                }
            },
            {
                $lookup: {
                    from: 'xlspoints',
                    localField: '_id',
                    foreignField: 'orderId',
                    as: 'xlsPoints'
                }
            },
            {
                $addFields: {
                    ptpPointValue: PTP_POINT_VALUE_EXPR
                }
            },
            {
                $addFields: {
                    // Effective amount per payment type:
                    //  - Points + CARD / Points → prev_amount (fallback amount)
                    //  - POINT_TO_POINT          → xlspoints.pointValue (ptpPointValue)
                    //  - everything else         → amount
                    effAmount: {
                        $cond: [
                            { $in: ['$payment_type', ['Points + CARD', 'Points']] },
                            { $cond: [{ $gt: ['$prev_amount', 0] }, '$prev_amount', '$amount'] },
                            { $cond: [{ $eq: ['$payment_type', 'POINT_TO_POINT'] }, '$ptpPointValue', '$amount'] },
                        ],
                    },
                }
            },
            {
                $group: {
                    _id:            '$payment_type',
                    totalTxn:       { $sum: 1 },
                    capturedTxn:    { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, 1, 0] } },
                    totalAmount:    { $sum: '$effAmount' },
                    capturedAmount: { $sum: { $cond: [{ $eq: ['$status', 'CAPTURED'] }, '$effAmount', 0] } }
                }
            }
        ];

        const pmStats = await orders_model.aggregate(pmPipeline);

        // Build paymentMethods array in a fixed order; unknown = any type not in this list
        const pmOrder = ['CARD', 'Points + CARD', 'Points', 'EMI', 'POINT_TO_POINT'];
        const knownTypes = new Set(pmOrder);
        const pmMap = {};
        pmStats.forEach(p => { if (p._id) pmMap[p._id] = p; });
        const paymentMethods = pmOrder.map(pt => {
            const p = pmMap[pt] || { totalTxn: 0, capturedTxn: 0, totalAmount: 0, capturedAmount: 0 };
            return {
                payment_type:    pt,
                totalTxn:        p.totalTxn || 0,
                capturedTxn:     p.capturedTxn || 0,
                totalAmount:     (p.totalAmount || 0) / 100,
                capturedAmount:  (p.capturedAmount || 0) / 100,
                captureRate:     p.totalTxn > 0 ? +((p.capturedTxn / p.totalTxn) * 100).toFixed(1) : 0
            };
        });

        // Aggregate all unrecognised payment types (including null/empty) into an "Unknown" bucket
        const unknownEntries = pmStats.filter(p => !knownTypes.has(p._id));
        if (unknownEntries.length > 0) {
            const sumPm = f => unknownEntries.reduce((a, p) => a + (p[f] || 0), 0);
            const uTotalTxn = sumPm('totalTxn');
            paymentMethods.push({
                payment_type:   'Unknown',
                totalTxn:       uTotalTxn,
                capturedTxn:    sumPm('capturedTxn'),
                totalAmount:    sumPm('totalAmount') / 100,
                capturedAmount: sumPm('capturedAmount') / 100,
                captureRate:    uTotalTxn > 0 ? +((sumPm('capturedTxn') / uTotalTxn) * 100).toFixed(1) : 0
            });
        }

        // Captured amount now comes from the same cardStats pipeline (which includes the
        // xlspoints lookup), so there is a single source of truth and one fewer round-trip.
        const capturedAmount = (s.capturedAmount || 0) / 100;

        // Compute total refunded amount from per-terminal rows
        const refundedAmount = rows.reduce((sum, r) =>
            sum + (r.cashRefundAmount || 0) + (r.cashPtsRefundAmount || 0) + (r.pointsRefundAmount || 0) + (r.emiRefundAmount || 0), 0);

        return {
            status: true,
            data: {
                cards: {
                    totalAmount:     (s.totalAmount || 0) / 100,
                    capturedAmount,
                    capturedTxn:     s.capturedTxn || 0,
                    successPercent:  s.totalTxn > 0 ? +((s.capturedTxn / s.totalTxn) * 100).toFixed(1) : 0,
                    droppedTxn:      s.droppedTxn || 0,
                    droppedPercent:  s.totalTxn > 0 ? +((s.droppedTxn / s.totalTxn) * 100).toFixed(1) : 0,
                    refundedTxn:     s.refundedTxn || 0,
                    refundedAmount,
                    refundedPercent: s.totalTxn > 0 ? +((s.refundedTxn / s.totalTxn) * 100).toFixed(1) : 0,
                    totalTxn:        s.totalTxn || 0
                },
                paymentMethods,
                rows
            }
        };
    } catch (error) {
        console.error('eodReportService.getEodReport error:', error);
        return { status: false, message: error.message || 'Internal server error' };
    }
};
