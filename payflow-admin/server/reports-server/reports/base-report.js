/**
 * BaseReport - Abstract base class for all reports
 * All report implementations must extend this class and implement required methods
 */
class BaseReport {
  constructor(config) {
    this.reportType = config.reportType;
    this.dataSource = config.dataSource; // Model name
  }

  /**
   * Fetch data based on filters
   * @param {Object} filters - Filter criteria
   * @param {Object} pagination - { page: 1, limit: 50 }
   * @returns {Promise<Object>} - { records: [], totalCount: number }
   */
  async fetchData(filters, pagination) {
    throw new Error(`fetchData() must be implemented in ${this.reportType} report`);
  }

  /**
   * Apply business logic transformations
   * @param {Array} records - Raw records from database
   * @returns {Promise<Array>} - Transformed records
   */
  async transform(records) {
    // Default: no transformation
    return records;
  }

  /**
   * Format data for export
   * @param {Array} records - Records to format
   * @param {String} format - "pdf", "csv", "excel"
   * @returns {Promise<Object>} - Formatted data structure
   */
  async formatForExport(records, format) {
    throw new Error(`formatForExport() must be implemented in ${this.reportType} report`);
  }

  /**
   * Validate filters before execution
   * @param {Object} filters - Filter object to validate
   * @returns {Boolean} - Valid or not
   */
  validateFilters(filters) {
    // Default: accept all filters
    // Override in child class for custom validation
    return true;
  }

  /**
   * Get report metadata
   * @returns {Object} - Report metadata
   */
  getMetadata() {
    return {
      reportType: this.reportType,
      dataSource: this.dataSource,
    };
  }
}

module.exports = BaseReport;
