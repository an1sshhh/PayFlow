const BaseReport = require('../base-report');
const Order = require('../../../models/order_model');
const mongoose = require('mongoose');
const moment = require('moment-timezone');

class FunnelReport extends BaseReport {
  constructor() {
    super({
      reportType: 'funnel',
      dataSource: 'order_model'
    });

    this.trackedStatuses = [
      'CREATED',
      'CAPTURED',
      'PENDING',
      'FAIL',
      'DROPED',
      'REFUNDED',
      'PARTIAL_REFUNDED'
    ];

    this.statusNameMap = {
      CREATED: 'CREATED',
      CAPTURED: 'CAPTURED',
      PENDING: 'PENDING',
      FAIL: 'FAIL',
      DROPED: 'DROPED',
      REFUNDED: 'REFUNDED',
      PARTIAL_REFUNDED: 'PARTIAL_REFUNDED',
      ISSETTLED: 'ISSETTLED'
    };
  }

  /**
   * Validate filters
   */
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

  /**
   * Fetch funnel data
   */
  async fetchData(filters, pagination = null) {
    const {from_date, to_date, merchant_id, acquirer_id, payment_type, curr_code} = filters;

    // Build date range (default: today UTC)
    const startDate = from_date
      ? moment.utc(from_date).startOf('day').toDate()
      : moment.utc().startOf('day').toDate();
    const endDate = to_date
      ? moment.utc(to_date).endOf('day').toDate()
      : moment.utc().endOf('day').toDate();

    // Base match
    const baseMatch = {createdAt: {$gte: startDate, $lte: endDate}};
    if (merchant_id && mongoose.Types.ObjectId.isValid(merchant_id)) {
      baseMatch['merchant.id'] = new mongoose.Types.ObjectId(merchant_id);
    }
    if (acquirer_id) {
      baseMatch['acquirer_id'] = acquirer_id;
    }
    if (payment_type) {
      baseMatch['payment_type'] = payment_type;
    }
    if (curr_code) {
      baseMatch['curr_code'] = curr_code;
    }

    // Aggregation pipeline
    const pipeline = this.buildAggregationPipeline(baseMatch);
    
    const [result] = await Order.aggregate(pipeline);
    
    // Transform the result
    const records = this.transformAggregationResult(result, startDate, endDate, filters);
    
    return {
      records,
      totalCount: records.statusMetrics?.length || 0,
      filters: { from_date, to_date, merchant_id, acquirer_id, payment_type, curr_code }
    };
  }

  buildAggregationPipeline(baseMatch) {
    return [
      { $match: baseMatch },
      {
        $facet: {
          status_metrics: [
            {
              $addFields: {
                statusBucket: {
                  $cond: [{ $eq: ['$status', 'FAIL'] }, 'FAIL', '$status']
                }
              }
            },
            { $match: { statusBucket: { $in: this.trackedStatuses } } },
            {
              $group: {
                _id: '$statusBucket',
                totalTransactionCount: { $sum: 1 },
                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
              }
            },
            { $sort: { _id: 1 } }
          ],
          failure_reason_metrics: [
            {
              $addFields: {
                statusBucket: {
                  $cond: [{ $eq: ['$status', 'FAIL'] }, 'FAIL', '$status']
                }
              }
            },
            { $match: { statusBucket: 'FAIL' } },
            {
              $addFields: {
                failureReasonLabel: {
                  $let: {
                    vars: {
                      reason: {
                        $ifNull: [
                          '$failure_reason.step',
                          {
                            $ifNull: [
                              '$failure_reason.message',
                              {
                                $ifNull: [
                                  '$failure_reason.code',
                                  { $ifNull: ['$message', 'UNKNOWN'] }
                                ]
                              }
                            ]
                          }
                        ]
                      }
                    },
                    in: {
                      $cond: [
                        {
                          $eq: [
                            { $strLenCP: { $trim: { input: { $toString: '$$reason' } } } },
                            0
                          ]
                        },
                        'UNKNOWN',
                        { $toString: '$$reason' }
                      ]
                    }
                  }
                }
              }
            },
            {
              $group: {
                _id: '$failureReasonLabel',
                totalTransactionCount: { $sum: 1 },
                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
              }
            },
            { $sort: { totalTransactionCount: -1, _id: 1 } }
          ],
          issettled_metrics: [
            { $match: { issettled: true } },
            {
              $group: {
                _id: null,
                totalTransactionCount: { $sum: 1 },
                totalTransactionAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
              }
            }
          ],
          overall: [
            {
              $group: {
                _id: null,
                totalTransactions: { $sum: 1 },
                totalAmountMinor: { $sum: { $ifNull: ['$amount', 0] } }
              }
            }
          ]
        }
      }
    ];
  }

  transformAggregationResult(result, startDate, endDate, filters) {
    const toMajorAmount = (minor) => Math.round(((minor || 0) / 100) * 100) / 100;

    const statusMetricMap = (result.status_metrics || []).reduce((acc, item) => {
      acc[item._id] = {
        totalTransactionCount: item.totalTransactionCount || 0,
        totalTransactionAmountMinor: item.totalTransactionAmountMinor || 0
      };
      return acc;
    }, {});

    const overall = (result.overall && result.overall.length > 0)
      ? result.overall[0]
      : { totalTransactions: 0, totalAmountMinor: 0 };

    const statusMetrics = this.trackedStatuses.map((statusCode) => {
      if (statusCode === 'CREATED') {
        return {
          status: statusCode,
          statusName: this.statusNameMap[statusCode],
          totalTransactionCount: overall.totalTransactions || 0,
          totalTransactionAmount: toMajorAmount(overall.totalAmountMinor || 0)
        };
      }
      const metric = statusMetricMap[statusCode] || { totalTransactionCount: 0, totalTransactionAmountMinor: 0 };
      return {
        status: statusCode,
        statusName: this.statusNameMap[statusCode],
        totalTransactionCount: metric.totalTransactionCount,
        totalTransactionAmount: toMajorAmount(metric.totalTransactionAmountMinor)
      };
    });

    const settledRaw = (result.issettled_metrics && result.issettled_metrics.length > 0)
      ? result.issettled_metrics[0]
      : { totalTransactionCount: 0, totalTransactionAmountMinor: 0 };

    const settledMetric = {
      status: 'ISSETTLED',
      statusName: this.statusNameMap.ISSETTLED,
      totalTransactionCount: settledRaw.totalTransactionCount || 0,
      totalTransactionAmount: toMajorAmount(settledRaw.totalTransactionAmountMinor || 0)
    };

    const failureReasonMetrics = (result.failure_reason_metrics || []).map((item) => ({
      failureReason: item._id || 'UNKNOWN',
      totalTransactionCount: item.totalTransactionCount || 0,
      totalTransactionAmount: toMajorAmount(item.totalTransactionAmountMinor || 0)
    }));

    return {
      from_date: filters.from_date || startDate.toISOString().split('T')[0],
      to_date: filters.to_date || endDate.toISOString().split('T')[0],
      statusMetrics: [...statusMetrics, settledMetric],
      failureReasonMetrics,
      summary: {
        totalTransactions: overall.totalTransactions || 0,
        totalTransactionAmount: toMajorAmount(overall.totalAmountMinor || 0),
        settledTransactionCount: settledMetric.totalTransactionCount,
        settledTransactionAmount: settledMetric.totalTransactionAmount
      }
    };
  }

  /**
   * Format for export
   */
  async formatForExport(records, format) {
    if (format === 'csv') {
      return this.formatForCSV(records);
    }
    if (format === 'pdf') {
      return this.formatForPDF(records);
    }
    return records;
  }

  formatForCSV(data) {
    const headers = ['Status', 'Status Name', 'Transaction Count', 'Transaction Amount'];
    const rows = data.statusMetrics.map(m => [
      m.status,
      m.statusName,
      m.totalTransactionCount,
      m.totalTransactionAmount
    ]);

    return { headers, rows };
  }

  formatForPDF(data) {
    return {
      title: 'Funnel Report',
      dateRange: `${data.from_date} to ${data.to_date}`,
      statusMetrics: data.statusMetrics,
      failureReasonMetrics: data.failureReasonMetrics,
      summary: data.summary
    };
  }
}

module.exports = FunnelReport;
