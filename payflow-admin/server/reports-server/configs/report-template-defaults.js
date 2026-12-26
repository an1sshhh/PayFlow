/**
 * Starter Report Config templates for the Payment Transaction Report.
 *
 * Created once on server start (see seed.service.js#seedReportTemplates). After that they belong to
 * the admins: edits are never overwritten, and a template that was deleted is not brought back.
 * Column keys must exist in services/reportColumnCatalog.js, summary keys in services/reportSummaryCatalog.js.
 */
const PAYMENT_TRANSACTIONS = 'payment-transactions';
const { DEFAULT_COLUMN_KEYS } = require('../../services/reportColumnCatalog');

const cols = (...keys) => keys.map((key) => ({ key }));
const items = (...keys) => keys.map((key) => ({ key }));

// Report sections (see services/reportSectionCatalog.js), in dashboard order.
const sections = require('../../services/reportSectionCatalog').SECTIONS.map((sec, i) => ({
  reportType: PAYMENT_TRANSACTIONS,
  code: sec.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
  name: sec.label,
  description: sec.description,
  kind: 'section',
  section: sec.id,
  sort_order: (i + 1) * 10,
  columns: [],
}));

module.exports = [
  {
    reportType: PAYMENT_TRANSACTIONS,
    code: 'default',
    name: 'Default',
    description: 'What the report shows when no template is selected.',
    kind: 'columns',
    is_default: true,
    sort_order: 0,
    columns: cols(...DEFAULT_COLUMN_KEYS),
  },
  ...sections,
  // Summary (group-by) starter: keys in services/reportSummaryCatalog.js.
  {
    reportType: PAYMENT_TRANSACTIONS,
    code: 'merchant-summary',
    name: 'Merchant Summary',
    description: 'Transactions and amount per merchant, terminal, currency and status.',
    kind: 'summary',
    sort_order: 10,
    columns: [],
    summary: {
      groupBy: items('merchant_name', 'mid', 'terminal_name', 'curr_code', 'status'),
      measures: items('txn_count', 'total_amount'),
    },
  },
  {
    reportType: PAYMENT_TRANSACTIONS,
    code: 'finance-view',
    name: 'Finance View',
    description: 'Amounts, refunds and settlement for reconciling money.',
    sort_order: 10,
    columns: cols(
      'created_at', 'trans_id', 'merchant_order_token', 'status', 'merchant_name', 'mid',
      'amount', 'curr_code', 'refunded_amount', 'settlement_amount', 'net_amount',
      'settlement_currency', 'settlement_status', 'payment_type', 'acquirer_name'
    ),
  },
  {
    reportType: PAYMENT_TRANSACTIONS,
    code: 'operations-view',
    name: 'Operations View',
    description: 'Day-to-day tracking: who paid through which terminal and acquirer.',
    sort_order: 20,
    columns: cols(
      'status', 'trans_id', 'merchant_order_token', 'created_at', 'merchant_name', 'terminal_name',
      'acquirer_name', 'acquirer_transaction_id', 'ni_order_id', 'payment_type', 'amount', 'curr_code', 'message'
    ),
  },
  {
    reportType: PAYMENT_TRANSACTIONS,
    code: 'failure-analysis',
    name: 'Failure Analysis',
    description: 'Why payments failed, and at which step and source.',
    sort_order: 30,
    columns: cols(
      'created_at', 'trans_id', 'merchant_order_token', 'merchant_name', 'status', 'amount', 'curr_code',
      'payment_type', 'acquirer_name', 'failure_message', 'failure_step', 'failure_source', 'failure_code'
    ),
  },
  {
    reportType: PAYMENT_TRANSACTIONS,
    code: 'reconciliation',
    name: 'Reconciliation',
    description: 'Acquirer references and recon status for matching against bank files.',
    sort_order: 40,
    columns: cols(
      'trans_id', 'merchant_order_token', 'created_at', 'status', 'amount', 'curr_code', 'acquirer_name',
      'acquirer_transaction_id', 'ul_acquirer_transaction_id', 'ni_order_id', 'recon_status', 'sftp_file_name'
    ),
  },
  {
    reportType: PAYMENT_TRANSACTIONS,
    code: 'card-and-bin',
    name: 'Card & BIN',
    description: 'Card network, type and issuer details from the BIN.',
    sort_order: 50,
    columns: cols(
      'trans_id', 'created_at', 'status', 'amount', 'curr_code', 'payment_type', 'card_bin', 'card_brand', 'bin_from', 'bin_to',
      'bin_status', 'card_type', 'card_scheme', 'card_kind', 'bin_description'
    ),
  },
  {
    reportType: PAYMENT_TRANSACTIONS,
    code: 'points-and-rewards',
    name: 'Points & Rewards',
    description: 'Points redeemed and their value per transaction.',
    sort_order: 60,
    columns: cols(
      'trans_id', 'created_at', 'status', 'amount', 'curr_code', 'payment_type',
      'points_redeemed', 'point_amount', 'ratio', 'link_id'
    ),
  },
];
