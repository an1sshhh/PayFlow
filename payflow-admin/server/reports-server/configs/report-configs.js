/**
 * Report Configurations
 * Shared definition used by both the standalone seed script and auto-seed on startup.
 * Add/edit report configurations here — changes auto-apply on server restart.
 */
const reportConfigs = [
  {
    reportId: 'RPT-SUMMARY-001',
    reportType: 'summary',
    reportName: 'Summary Report',
    description: 'Merchant transaction summary with KPIs, charts, terminal and card breakdowns',
    view: true,
    schedule: true,
    status: 'active',
    config: {
      dataSource: 'order_model',
      defaultFilters: {},
      allowedExports: ['pdf'],
      fields: ['from_date', 'to_date', 'merchant_id', 'status', 'terminal_id']
    },
    permissions: {
      roles: ['admin', 'merchant', 'reseller'],
      merchants: [],
      users: []
    }
  },
  {
    reportId: 'RPT-FUNNEL-001',
    reportType: 'funnel',
    reportName: 'Funnel Report',
    description: 'Transaction funnel analysis with status breakdowns and failure reasons',
    view: true,
    schedule: true,
    status: 'active',
    config: {
      dataSource: 'order_model',
      defaultFilters: {},
      allowedExports: ['pdf'],
      fields: [
        'from_date',
        'to_date',
        'merchant_id',
        'acquirer_id',
        'payment_type',
        'curr_code'
      ]
    },
    permissions: {
      roles: ['admin', 'merchant', 'reseller'],
      merchants: [],
      users: []
    }
  },
  {
    reportId: 'RPT-TRANSACTIONS-001',
    reportType: 'transactions',
    reportName: 'Transactions Report',
    description: 'Exportable transactions report (CSV/Excel/PDF) with filters',
    view: true,
    schedule: true,
    status: 'active',
    config: {
      dataSource: 'order_model',
      defaultFilters: {},
      allowedExports: ['csv'],
      fields: [
        'from_date',
        'to_date',
        'merchant_id',
        'acquirer_id',
        'status',
        'curr_code'
      ]
    },
    permissions: {
      roles: ['admin', 'merchant', 'reseller'],
      merchants: [],
      users: []
    }
  },
  {
    reportId: 'RPT-PAYMENT-TRANSACTIONS-001',
    reportType: 'payment-transactions',
    reportName: 'Payment Transaction Report',
    description: 'Payments > Transactions page (filters, table, Excel export) with scheduled Excel delivery',
    view: true,
    schedule: true,
    status: 'active',
    config: {
      dataSource: 'order_model',
      defaultFilters: {},
      allowedExports: ['excel'],
      fields: [
        'from_date',
        'to_date',
        'merchant_id',
        'curr_code'
      ]
    },
    permissions: {
      roles: ['admin', 'merchant', 'reseller'],
      merchants: [],
      users: []
    }
  },
  {
    reportId: 'RPT-ORDER-TRANSACTION-001',
    reportType: 'order-transaction',
    reportName: 'Order Transaction Report',
    description: 'Dynamic CSV export of order transaction documents with download history',
    view: true,
    schedule: true,
    status: 'active',
    config: {
      dataSource: 'order_model',
      defaultFilters: {},
      allowedExports: ['csv'],
      fields: [
        'from_date',
        'to_date',
        'merchant_id',
        'merchant_mid',
        'acquirer_id',
        'acquirer_code',
        'status',
        'curr_code'
      ]
    },
    permissions: {
      roles: ['admin', 'merchant', 'reseller'],
      merchants: [],
      users: []
    }
  },
  {
    reportId: 'RPT-RECON-TRANSACTION-001',
    reportType: 'recon-transaction',
    reportName: 'Recon Transaction Report',
    description: 'Reconcilied transaction records with export support',
    view: true,
    schedule: true,
    status: 'active',
    config: {
      dataSource: 'recon_mrt_transactions',
      defaultFilters: {},
      allowedExports: ['csv'],
      fields: [
        'from_date',
        'to_date',
        'mid',
        'terminal_id',
        'transaction_id',
        'merchant_token'
      ]
    },
    permissions: {
      roles: ['admin', 'merchant'],
      merchants: [],
      users: []
    }
  },
  {
    reportId: 'RPT-RECON-TXN-LOGS-001',
    reportType: 'recon-txn-audit-logs',
    reportName: 'Recon Txn Audit Logs',
    description: 'Audit logs for recon transactions with push status and messages',
    view: true,
    schedule: false,
    status: 'active',
    config: {
      dataSource: 'recon_txn_logs',
      defaultFilters: {},
      allowedExports: ['csv'],
      fields: [
        'from_date',
        'to_date',
        'transaction_id',
        'merchant_order_token',
        'mid',
        'terminal_id',
        'push_status'
      ]
    },
    permissions: {
      roles: ['admin'],
      merchants: [],
      users: []
    }
  },
  {
    reportId: 'RPT-ENBD-EOD-001',
    reportType: 'enbd-eod',
    reportName: 'ENBD EOD Report',
    description: 'ENBD end-of-day settlement report with PDF export only',
    view: true,
    schedule: true,
    status: 'active',
    config: {
      dataSource: 'order_model',
      defaultFilters: {},
      allowedExports: ['pdf'],
      fields: [
        'from_date',
        'to_date'
      ]
    },
    permissions: {
      roles: ['admin'],
      merchants: [],
      users: []
    }
  },
  {
    reportId: 'RPT-RECON-TXN-COMPARE-001',
    reportType: 'recon-txn-compare',
    reportName: 'ENBD Recon Transaction Compare Report',
    description: 'Compares recon transactions against PayFlow orders (amount, points, status) with CSV export',
    view: true,
    schedule: true,
    status: 'active',
    config: {
      dataSource: 'recon_mrt_transactions',
      defaultFilters: {},
      allowedExports: ['csv', 'pdf'],
      fields: [
        'from_date',
        'to_date'
      ]
    },
    permissions: {
      roles: ['admin'],
      merchants: [],
      users: []
    }
  }
];

module.exports = reportConfigs;
