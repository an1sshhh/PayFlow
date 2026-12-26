/**
 * Report Generator Service
 * Core service for generating reports
 */

const reportRegistry = require('../controllers/report-registry.controller');

class ReportGeneratorService {
  /**
   * Generate report with pagination
   * @param {String} reportType - Type of report
   * @param {Object} filters - Filter criteria
   * @param {Object} pagination - { page: 1, limit: 50 }
   * @returns {Promise<Object>} - { records, totalCount, pagination }
   */
  async generateReport(reportType, filters, pagination = { page: 1, limit: 50 }) {
    try {
      const report = reportRegistry.getReport(reportType);

      // Validate filters
      if (!report.validateFilters(filters)) {
        throw new Error('Invalid filters provided');
      }

      // Fetch data
      const { records, totalCount } = await report.fetchData(filters, pagination);

      // Transform data (if needed)
      const transformedRecords = await report.transform(records);

      return {
        records: transformedRecords,
        totalCount,
        pagination: {
          currentPage: pagination.page,
          totalPages: Math.ceil(totalCount / pagination.limit),
          limit: pagination.limit,
          totalRecords: totalCount
        }
      };
    } catch (error) {
      console.error(`Report generation error for ${reportType}:`, error);
      throw error;
    }
  }

  /**
   * Export report (no pagination, all data)
   * @param {String} reportType - Type of report
   * @param {Object} filters - Filter criteria
   * @param {String} format - "pdf", "csv", "excel"
   * @returns {Promise<Object>} - Formatted data for export
   */
  async exportReport(reportType, filters, format) {
    try {
      const report = reportRegistry.getReport(reportType);

      // Validate filters
      if (!report.validateFilters(filters)){
        throw new Error('Invalid filters provided');
      }

      // Fetch all data (no pagination limit for export)
      const { records } = await report.fetchData(filters, { page: 1, limit: 100000 });

      // Format for export
      const formattedData = await report.formatForExport(records, format);

      return formattedData;
    } catch (error) {
      console.error(`Report export error for ${reportType}:`, error);
      throw error;
    }
  }
}

module.exports = new ReportGeneratorService();
