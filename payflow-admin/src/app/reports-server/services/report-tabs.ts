/** The report types in the order of their tabs, on both View reports and Schedule reports. */
export const REPORT_TABS: readonly { id: string; itemName: string }[] = [
  { id: 'funnel', itemName: 'Funnel' },
  { id: 'summary', itemName: 'Summary' },
  { id: 'transactions', itemName: 'Transactions' },
  { id: 'payment-transactions', itemName: 'Payment transactions' },
  { id: 'order-transaction', itemName: 'Order transactions' },
];

/** The given reports in tab order under their tab names. One that is not known keeps its own name, at the end. */
export function asReportTabs(reports: { id: string; itemName: string }[]): { id: string; itemName: string }[] {
  const known = new Set(REPORT_TABS.map(tab => tab.id));
  const given = new Set(reports.map(report => report.id));
  return [...REPORT_TABS.filter(tab => given.has(tab.id)), ...reports.filter(report => !known.has(report.id))];
}
