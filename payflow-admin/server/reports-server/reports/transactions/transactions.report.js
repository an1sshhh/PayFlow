/**
 * Transactions Report
 * View-only report — delegates to the existing async order-transaction-report service
 * for CSV export and provides paginated list + download history.
 *
 * Endpoints (added to reports.routes.js):
 *   GET  /api/reports/view/transactions/generate   — queue a new CSV report
 *   POST /api/reports/view/transactions/list       — paginated download history
 *   GET  /api/reports/view/transactions/download/:name — download generated CSV
 */

const BaseReport = require('../base-report');
const orders_model = require('../../../models/order_model');
const moment = require('moment-timezone');
const mongoose = require('mongoose');

const TIMEZONE = 'Asia/Kolkata';

class TransactionsReport extends BaseReport {
  constructor() {
    super({
      reportType: 'transactions',
      dataSource: 'order_model'
    });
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

  async fetchData(filters, pagination = { page: 1, limit: 50 }) {
    const { from_date, to_date, merchant_id, acquirer_id, status, curr_code } = filters;

    const matchQuery = {};

    if (from_date) {
      matchQuery.createdAt = {
        ...matchQuery.createdAt,
        $gte: new Date(moment(from_date).tz(TIMEZONE).startOf('day').toISOString())
      };
    }
    if (to_date) {
      matchQuery.createdAt = {
        ...matchQuery.createdAt,
        $lte: new Date(moment(to_date).tz(TIMEZONE).endOf('day').toISOString())
      };
    }
    if (status)    matchQuery.status = status;
    if (curr_code) matchQuery.curr_code = curr_code;
    if (acquirer_id) matchQuery.acquirer_id = acquirer_id;
    if (merchant_id && mongoose.Types.ObjectId.isValid(merchant_id)) {
      matchQuery['merchant.id'] = new mongoose.Types.ObjectId(merchant_id);
    }

    const skip = (pagination.page - 1) * pagination.limit;

    const [records, totalCount] = await Promise.all([
      orders_model
        .find(matchQuery)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(pagination.limit)
        .lean(),
      orders_model.countDocuments(matchQuery)
    ]);

    return { records, totalCount };
  }

  async formatForExport(records, format) {
    if (format === 'csv') {
      const headers = [
        'Trans ID', 'Merchant Order Token', 'Currency', 'Amount',
        'Status', 'Merchant Name', 'Acquirer', 'Payment Type',
        'Customer Email', 'Settlement Status', 'Created At'
      ];
      const rows = records.map(r => [
        r.trans_id || '',
        r.merchant_order_token || '',
        r.curr_code || '',
        r.amount != null ? (r.amount / 100).toFixed(2) : '0.00',
        r.status || '',
        r.merchant?.name || '',
        r.acquirer_name || r.acquirer || '',
        r.payment_type || '',
        r.customer_email || '',
        r.settlement_status || '',
        r.createdAt ? moment(r.createdAt).tz(TIMEZONE).format('DD/MM/YYYY HH:mm:ss') : ''
      ]);
      return { headers, rows };
    }
    return records;
  }
}

module.exports = TransactionsReport;
