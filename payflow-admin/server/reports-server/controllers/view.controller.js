/**
 * View Controller
 * Handles all view operations for reports
 */

const reportGeneratorService = require('../services/report-generator.service');
const exportService = require('../services/export.service');

class ViewController {
  /**
   * Filter reports with pagination
   * POST /api/reports/view/filter
   */
  async filterReport(req, res) {
    try {
      const { reportType, filters, pagination, sort } = req.body;

      if (!reportType) {
        return res.status(400).json({
          status: false,
          message: 'reportType is required'
        });
      }

      const paginationParams = {
        page: pagination?.page || 1,
        limit: pagination?.limit || 50
      };

      const result = await reportGeneratorService.generateReport(
        reportType,
        filters || {},
        paginationParams
      );

      return res.json({
        status: true,
        data: result
      });
    } catch (error) {
      console.error('Filter report error:', error);
      return res.status(500).json({
        status: false,
        message: error.message || 'Internal server error'
      });
    }
  }

  /**
   * Export report to PDF
   * GET /api/reports/view/export/pdf
   */
  async exportPDF(req, res) {
    try {
      const { reportType, filters } = req.query;

      if (!reportType) {
        return res.status(400).json({
          status: false,
          message: 'reportType is required'
        });
      }

      const parsedFilters = filters ? JSON.parse(filters) : {};

      const formattedData = await reportGeneratorService.exportReport(
        reportType,
        parsedFilters,
        'pdf'
      );

      const fileName = `${reportType}-${Date.now()}.pdf`;
      const filePath = await exportService.exportToPDF(formattedData, reportType, fileName);

      return res.download(filePath, fileName, (err) => {
        if (err) {
          console.error('PDF download error:', err);
        }
      });
    } catch (error) {
      console.error('Export PDF error:', error);
      return res.status(500).json({
        status: false,
        message: error.message || 'Internal server error'
      });
    }
  }

  /**
   * Export report to CSV
   * GET /api/reports/view/export/csv
   */
  async exportCSV(req, res) {
    try {
      const { reportType, filters } = req.query;

      if (!reportType) {
        return res.status(400).json({
          status: false,
          message: 'reportType is required'
        });
      }

      const parsedFilters = filters ? JSON.parse(filters) : {};

      const formattedData = await reportGeneratorService.exportReport(
        reportType,
        parsedFilters,
        'csv'
      );

      const fileName = `${reportType}-${Date.now()}.csv`;
      const filePath = await exportService.exportToCSV(formattedData, fileName);

      return res.download(filePath, fileName, (err) => {
        if (err) {
          console.error('CSV download error:', err);
        }
      });
    } catch (error) {
      console.error('Export CSV error:', error);
      return res.status(500).json({
        status: false,
        message: error.message || 'Internal server error'
      });
    }
  }

  /**
   * Export report to Excel
   * GET /api/reports/view/export/excel
   */
  async exportExcel(req, res) {
    try {
      const { reportType, filters } = req.query;

      if (!reportType) {
        return res.status(400).json({
          status: false,
          message: 'reportType is required'
        });
      }

      const parsedFilters = filters ? JSON.parse(filters) : {};

      const formattedData = await reportGeneratorService.exportReport(
        reportType,
        parsedFilters,
        'excel'
      );

      const fileName = `${reportType}-${Date.now()}.xlsx`;
      const filePath = await exportService.exportToExcel(formattedData, fileName);

      return res.download(filePath, fileName, (err) => {
        if (err) {
          console.error('Excel download error:', err);
        }
      });
    } catch (error) {
      console.error('Export Excel error:', error);
      return res.status(500).json({
        status: false,
        message: error.message || 'Internal server error'
      });
    }
  }
}

module.exports = new ViewController();
