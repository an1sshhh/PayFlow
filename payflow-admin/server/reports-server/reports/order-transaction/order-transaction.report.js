const BaseReport = require('../base-report');
const ordersModel = require('../../../models/order_model');
const orderTransactionReportService = require('../../services/order-transaction-report.service');
const mongoose = require('mongoose');

class OrderTransactionReport extends BaseReport {
  constructor() {
    super({
      reportType: 'order-transaction',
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
    const matchQuery = orderTransactionReportService.buildMatchQuery(filters);
    const page = Number(pagination.page) > 0 ? Number(pagination.page) : 1;
    const limit = Number(pagination.limit) > 0 ? Number(pagination.limit) : 50;
    const skip = (page - 1) * limit;

    const [records, totalCount] = await Promise.all([
      ordersModel
        .find(matchQuery)
        .sort({ _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ordersModel.countDocuments(matchQuery)
    ]);

    return { records, totalCount };
  }

  async formatForExport(records) {
    return records.map((record) => orderTransactionReportService.flattenDocument(record));
  }
}

module.exports = OrderTransactionReport;
