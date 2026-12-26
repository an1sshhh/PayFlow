/**
 * Report Registry
 * Centralized registry for all report types
 * Add new reports here to make them available system-wide
 */

const FunnelReport = require('../reports/funnel/funnel.report');
const SummaryReport = require('../reports/summary/summary.report');
const TransactionsReport = require('../reports/transaction-report/transactions.report');
const OrderTransactionReport = require('../reports/order-transaction/order-transaction.report');
// Import other reports as they are implemented
// const TransactionsReport = require('../reports/transactions/transactions.report');

class ReportRegistry {
  constructor() {
    this.reports = new Map();
    this.registerAllReports();
  }

  registerAllReports() {
    // Register funnel report
    this.reports.set('funnel', new FunnelReport());

    // Register summary report
    this.reports.set('summary', new SummaryReport());

    // Register transactions report (view-only, async CSV export)
    this.reports.set('transactions', new TransactionsReport());

    // Register order transaction report (view + async CSV export)
    this.reports.set('order-transaction', new OrderTransactionReport());

    // TODO: Register other reports as they are migrated
    // this.reports.set('profit-and-loss', new ProfitAndLossReport());
    // this.reports.set('sale-rate', new SaleRateReport());
    // this.reports.set('buy-rate', new BuyRateReport());
    // this.reports.set('scheduler', new SchedulerReport());
    // this.reports.set('subscriptions', new SubscriptionsReport());
    // this.reports.set('sftp-logs', new SftpLogsReport());
    // this.reports.set('sftp-report', new SftpReport());
  }

  getReport(reportType) {
    const report = this.reports.get(reportType);
    if (!report) {
      throw new Error(`Report type '${reportType}' not found or not yet implemented`);
    }
    return report;
  }

  getAllReportTypes() {
    return Array.from(this.reports.keys());
  }

  isReportRegistered(reportType) {
    return this.reports.has(reportType);
  }
}

// Export as singleton
module.exports = new ReportRegistry();
