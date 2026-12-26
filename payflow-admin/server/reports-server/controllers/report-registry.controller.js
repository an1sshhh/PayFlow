/**
 * Report Registry
 * Centralized registry for all report types
 * Add new reports here to make them available system-wide
 */

const FunnelReport = require('../reports/funnel/funnel.report');
const SummaryReport = require('../reports/summary/summary.report');
const TransactionsReport = require('../reports/transaction-report/transactions.report');
const OrderTransactionReport = require('../reports/order-transaction/order-transaction.report');
const ReconTransactionReport = require('../reports/recon-transaction/recon-transaction.report');
const ReconTxnAuditLogsReport = require('../reports/recon-txn-audit-logs/recon-txn-audit-logs.report');
const EnbdEodReport = require('../reports/enbd-eod/enbd-eod.report');
const ReconTxnCompareReport = require('../reports/recon-txn-compare/recon-txn-compare.report');
// Import other reports as they are implemented
// const TransactionsReport = require('../reports/transactions/transactions.report');
// const SettlementsReport = require('../reports/settlements/settlements.report');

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
    // this.reports.set('settlements', new SettlementsReport());
    // Register recon reports
    this.reports.set('recon-transaction', new ReconTransactionReport());
    this.reports.set('recon-txn-audit-logs', new ReconTxnAuditLogsReport());
    this.reports.set('enbd-eod', new EnbdEodReport());
    this.reports.set('recon-txn-compare', new ReconTxnCompareReport());
    // this.reports.set('payout-transactions', new PayoutTransactionsReport());
    // this.reports.set('recon-transaction', new ReconTransactionReport());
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
