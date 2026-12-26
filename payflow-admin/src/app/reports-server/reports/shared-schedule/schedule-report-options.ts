/**
 * Schedule form options per report type: what the add/edit schedule form allows for that report.
 * The All Schedules list uses these to edit any report's schedule in place, so they must match the
 * inputs each report's own schedule page (reports/<report>/schedule/*-schedule.component.ts) passes
 * to <app-generic-schedule>.
 */
export interface ScheduleReportOptions {
  reportLabel: string;
  showCurrency?: boolean;
  pdfOnly?: boolean;
  csvOnly?: boolean;
  excelOnly?: boolean;
  requireMerchant?: boolean;
  templateReportType?: string;
  defaultFormat?: 'csv' | 'pdf' | 'excel';
  multiMerchant?: boolean;
}

export const SCHEDULE_REPORT_OPTIONS: Readonly<Record<string, ScheduleReportOptions>> = {
  'funnel':               { reportLabel: 'Funnel Report', pdfOnly: true },
  'transactions':         { reportLabel: 'Transactions Report', showCurrency: false, csvOnly: true },
  'payment-transactions': {
    reportLabel: 'Payment Transaction Report',
    showCurrency: false,
    defaultFormat: 'excel',
    templateReportType: 'payment-transactions',
    multiMerchant: true,
  },
  'summary':              { reportLabel: 'Summary Report', pdfOnly: true },
  'order-transaction':    { reportLabel: 'Order Transaction Report', showCurrency: false, csvOnly: true },
  'recon-transaction':    { reportLabel: 'Recon Transaction Report', showCurrency: false, csvOnly: true },
  'enbd-eod':             { reportLabel: 'ENBD EOD Report', showCurrency: false, pdfOnly: true, requireMerchant: false },
};

/** The form options for a report type; unknown reports get the generic defaults under their display name. */
export function scheduleReportOptions(reportType: string, fallbackLabel: string): Required<ScheduleReportOptions> {
  const known = SCHEDULE_REPORT_OPTIONS[reportType];
  return {
    reportLabel: known?.reportLabel ?? fallbackLabel,
    showCurrency: known?.showCurrency ?? true,
    pdfOnly: known?.pdfOnly ?? false,
    csvOnly: known?.csvOnly ?? false,
    excelOnly: known?.excelOnly ?? false,
    requireMerchant: known?.requireMerchant ?? true,
    templateReportType: known?.templateReportType ?? '',
    defaultFormat: known?.defaultFormat ?? 'csv',
    multiMerchant: known?.multiMerchant ?? false,
  };
}
