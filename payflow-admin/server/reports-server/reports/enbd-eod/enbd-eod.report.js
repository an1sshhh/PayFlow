const BaseReport = require('../base-report');
const eodReportService = require('../../../services/eod_report');

class EnbdEodReport extends BaseReport {
  constructor() {
    super({
      reportType: 'enbd-eod',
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
    const result = await eodReportService.getEodReport({
      query: {
        from_date: filters.from_date,
        to_date: filters.to_date
      }
    });

    if (!result?.status) {
      throw new Error(result?.message || 'Failed to fetch ENBD EOD report data');
    }

    return {
      records: result.data,
      totalCount: result.data?.rows?.length || 0
    };
  }

  async transform(records) {
    return records;
  }

  async formatForExport(records, format) {
    if (format !== 'pdf') {
      throw new Error('ENBD EOD Report supports PDF format only');
    }
    return records;
  }
}

module.exports = EnbdEodReport;
