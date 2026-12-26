// Placeholder server-side report class copied from client component for integration.
// Original client component: src/app/reports/recon-transaction-report/recon-transaction-report.component.ts
const moment = require('moment-timezone');
const mongoose = require('mongoose');
const reconMrtTransactions = require('../../../models/recon_mrt_transactions');
const timezone = process.env.TIMEZONE || 'UTC';

class ReconTransactionReport {
  constructor() {
    this.name = 'recon-transaction-report';
    this.description = 'Recon Transaction report hosted in reports-server';
  }

  buildFilters(rawFilters = {}) {
    const filters = {};

    if (rawFilters.transaction_id && String(rawFilters.transaction_id).trim()) {
      filters.transaction_id = new RegExp(String(rawFilters.transaction_id).trim(), 'i');
    }

    if (rawFilters.mid && String(rawFilters.mid).trim()) {
      filters.mid = new RegExp(String(rawFilters.mid).trim(), 'i');
    }

    if (rawFilters.terminal_id && String(rawFilters.terminal_id).trim()) {
      filters.terminal_id = new RegExp(String(rawFilters.terminal_id).trim(), 'i');
    }

    if (rawFilters.merchant_token && String(rawFilters.merchant_token).trim()) {
      filters.merchant_token = new RegExp(String(rawFilters.merchant_token).trim(), 'i');
    }

    if (rawFilters.from_date || rawFilters.to_date) {
      filters.createdAt = {};

      if (rawFilters.from_date) {
        filters.createdAt.$gte = new Date(
          moment(rawFilters.from_date).tz(timezone).startOf('day').toISOString()
        );
      }

      if (rawFilters.to_date) {
        filters.createdAt.$lte = new Date(
          moment(rawFilters.to_date).tz(timezone).endOf('day').toISOString()
        );
      }
    }

    return filters;
  }

  // List handler compatible with reports.routes proxy
  async list(req, res) {
    try {
      const page = Number(req.body?.page) > 0 ? Number(req.body.page) : 1;
      const pagesize = Number(req.body?.pagesize) > 0 ? Number(req.body.pagesize) : 10;
      const sortby = req.body?.sortby || 'txn_datetime';
      const sortdirection = Number(req.body?.sortdirection) === 1 ? 1 : -1;
      const filters = this.buildFilters(req.body?.filters || {});

      const skip = (page - 1) * pagesize;
      const [items, total] = await Promise.all([
        reconMrtTransactions.find(filters).sort({ [sortby]: sortdirection, _id: sortdirection }).skip(skip).limit(pagesize).lean(),
        reconMrtTransactions.countDocuments(filters)
      ]);

      return res.json({ status: true, data: { items, total, total_pages: Math.ceil(total / pagesize), current_page: page } });
    } catch (error) {
      console.error('ReconTransactionReport.list error:', error);
      return res.status(500).json({ status: false, message: 'Failed to fetch recon transaction report' });
    }
  }

  // CSV download handler
  async download(req, res) {
    try {
      const filters = this.buildFilters(req.query || {});

      const items = await reconMrtTransactions.find(filters).sort({ createdAt: -1, _id: -1 }).lean();

      const headers = [
        'Transaction ID','Merchant ID (MID)','Terminal ID','Merchant Token','Amount','Currency','Redeem Points','Redeem Amount','Status Code','Status','Transaction DateTime','Created Date'
      ];

      const escapeCsv = (value) => {
        if (value === null || value === undefined || String(value).trim() === '') return '-';
        const stringValue = String(value);
        if (stringValue.includes(',') || stringValue.includes('"') || stringValue.includes('\n')) {
          return `"${stringValue.replace(/"/g, '""')}"`;
        }
        return stringValue;
      };

      const csvRows = [headers.join(',')];

      items.forEach((row) => {
        const formattedTxnDatetime = row.txn_datetime ? moment(row.txn_datetime).tz(timezone).format('DD/MM/YYYY HH:mm:ss') : '-';
        const formattedCreatedAt = row.createdAt ? moment(row.createdAt).tz(timezone).format('DD/MM/YYYY HH:mm:ss') : '-';

        csvRows.push([
          escapeCsv(row.transaction_id),
          escapeCsv(row.mid),
          escapeCsv(row.terminal_id),
          escapeCsv(row.merchant_token),
          escapeCsv(row.amount != null ? row.amount / 100 : null),
          escapeCsv(row.currency),
          escapeCsv(row.redeem_point),
          escapeCsv(row.redeem_amount != null ? row.redeem_amount / 100 : null),
          escapeCsv(row.status_code),
          escapeCsv(row.status),
          escapeCsv(formattedTxnDatetime),
          escapeCsv(formattedCreatedAt)
        ].join(','));
      });

      const fileName = `recon_transaction_report_${Date.now()}.csv`;
      const csvContent = csvRows.join('\n');

      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${fileName}"`, 'X-Record-Count': items.length.toString() });
      res.end(csvContent, 'binary');
    } catch (error) {
      console.error('ReconTransactionReport.download error:', error);
      if (!res.headersSent) return res.status(500).json({ status: false, message: 'Failed to export recon transaction report' });
    }
  }
}

module.exports = ReconTransactionReport;
