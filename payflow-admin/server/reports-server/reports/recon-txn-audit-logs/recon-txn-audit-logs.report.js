// Placeholder server-side report class copied from client component for integration.
// Original client component: src/app/reports/recon-txn-audit-logs/recon-txn-audit-logs.component.ts
const moment = require('moment-timezone');
const reconTxnLogs = require('../../../models/recon_txn_logs');
const timezone = process.env.TIMEZONE || 'UTC';

class ReconTxnAuditLogsReport {
  constructor() {
    this.name = 'recon-txn-audit-logs';
    this.description = 'Recon Transaction Audit Logs report - server implementation';
  }

  buildFilters(rawFilters = {}) {
    const filters = {};

    if (rawFilters.transaction_id && String(rawFilters.transaction_id).trim()) {
      filters.transaction_id = new RegExp(String(rawFilters.transaction_id).trim(), 'i');
    }

    if (rawFilters.merchant_order_token && String(rawFilters.merchant_order_token).trim()) {
      filters.merchant_order_token = new RegExp(String(rawFilters.merchant_order_token).trim(), 'i');
    }

    if (rawFilters.mid && String(rawFilters.mid).trim()) {
      filters.mid = new RegExp(String(rawFilters.mid).trim(), 'i');
    }

    if (rawFilters.terminal_id && String(rawFilters.terminal_id).trim()) {
      filters.terminal_id = new RegExp(String(rawFilters.terminal_id).trim(), 'i');
    }

    if (rawFilters.push_status && String(rawFilters.push_status).trim()) {
      filters.push_status = String(rawFilters.push_status).trim();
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

  async list(req, res) {
    try {
      const page = Number(req.body?.page) > 0 ? Number(req.body.page) : 1;
      const pagesize = Number(req.body?.pagesize) > 0 ? Number(req.body.pagesize) : 10;
      const filters = this.buildFilters(req.body?.filters || {});

      const skip = (page - 1) * pagesize;
      const [items, total] = await Promise.all([
        reconTxnLogs.find(filters).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(pagesize).lean(),
        reconTxnLogs.countDocuments(filters)
      ]);

      return res.json({ status: true, data: { items, total, total_pages: Math.ceil(total / pagesize), current_page: page } });
    } catch (error) {
      console.error('ReconTxnAuditLogsReport.list error:', error);
      return res.status(500).json({ status: false, message: 'Failed to fetch recon txn audit logs' });
    }
  }

  async download(req, res) {
    try {
      const filters = this.buildFilters(req.query || {});

      const items = await reconTxnLogs.find(filters).sort({ createdAt: -1, _id: -1 }).lean();

      const headers = [
        'Transaction ID','Merchant Order Token','Merchant ID (MID)','Terminal ID','Amount','Currency','Redeem Points','Redeem Amount','Status Code','Status','Transaction DateTime','Push Status','Message','Created Date'
      ];

      const escapeCsv = (value) => {
        if (value === null || value === undefined) return '';
        const stringValue = String(value);
        if (stringValue.includes(',') || stringValue.includes('"') || stringValue.includes('\n')) {
          return `"${stringValue.replace(/"/g, '""')}"`;
        }
        return stringValue;
      };

      const csvRows = [headers.join(',')];

      items.forEach((row) => {
        const formattedTxnDatetime = row.txn_datetime ? moment(row.txn_datetime).tz(timezone).format('DD/MM/YYYY HH:mm:ss') : '';
        const formattedCreatedAt = row.createdAt ? moment(row.createdAt).tz(timezone).format('DD/MM/YYYY HH:mm:ss') : '';

        csvRows.push([
          escapeCsv(row.transaction_id),
          escapeCsv(row.merchant_order_token),
          escapeCsv(row.mid),
          escapeCsv(row.terminal_id),
          escapeCsv(row.amount != null ? row.amount / 100 : null),
          escapeCsv(row.currency),
          escapeCsv(row.redeem_point),
          escapeCsv(row.redeem_amount != null ? row.redeem_amount / 100 : null),
          escapeCsv(row.status_code),
          escapeCsv(row.status),
          escapeCsv(formattedTxnDatetime),
          escapeCsv(row.push_status),
          escapeCsv(row.message),
          escapeCsv(formattedCreatedAt)
        ].join(','));
      });

      const fileName = `recon_txn_audit_logs_${Date.now()}.csv`;
      const csvContent = csvRows.join('\n');

      res.writeHead(200, { 'Content-Type': 'text/csv', 'Content-Disposition': `attachment; filename="${fileName}"`, 'X-Record-Count': items.length.toString() });
      res.end(csvContent, 'binary');
    } catch (error) {
      console.error('ReconTxnAuditLogsReport.download error:', error);
      if (!res.headersSent) return res.status(500).json({ status: false, message: 'Failed to export recon txn audit logs' });
    }
  }
}

module.exports = ReconTxnAuditLogsReport;
