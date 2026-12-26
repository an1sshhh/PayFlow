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
  }
];

module.exports = reportConfigs;
