const BaseReport = require('../base-report');

class ReconTxnCompareReport extends BaseReport {
  constructor() {
    super({
      reportType: 'recon-txn-compare',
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
    return true;
  }

  async fetchData(filters) {
    // Same compare rows as the Reports → Recon Transaction Compare page and its CSV export
    const { fetchReconTxnCompareRows } = require('../../../controllers/base.controller');
    const rows = await fetchReconTxnCompareRows({
      from_date: filters.from_date,
      to_date: filters.to_date,
      terminal_keys: filters.terminal_keys
    });

    return { records: rows, totalCount: rows.length };
  }

  async transform(records) {
    return records;
  }

  async formatForExport(records, format) {
    if (format !== 'csv' && format !== 'pdf') {
      throw new Error('ENBD Recon Transaction Compare Report supports CSV and PDF formats only');
    }
    return records;
  }
}

module.exports = ReconTxnCompareReport;
