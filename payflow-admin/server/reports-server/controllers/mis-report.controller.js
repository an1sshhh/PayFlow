const misReportGenerator = require('../services/mis-report-generator.service');
const AdminLogs = require('../../models/adminLogs');

/**
 * Generate an MIS report file from an MIS Config and stream it back for download.
 * GET /api/reports/view/mis-reports/generate?misConfigId=&from_date=&to_date=
 */
module.exports.generate = async (req, res) => {
  try {
    const { misConfigId, from_date, to_date } = req.query || {};
    const { content, mimeType, filename, recordCount } = await misReportGenerator.generateMisReportFile({
      misConfigId,
      from_date,
      to_date,
    });

    AdminLogs.addLogs({
      module_name: 'mis_report',
      module_label: 'MIS Report',
      module_id: misConfigId,
      action: 'Create',
      action_description: `Generated MIS Report (${recordCount} records) for config ${misConfigId}, ${from_date || ''} to ${to_date || ''}`,
      old_data: {},
      new_data: { misConfigId, from_date, to_date, recordCount },
      created_by: req.user?.id || null,
      created_by_name: req.user?.first_name || '',
      user_role: req.user?.role || '',
      req,
    }).catch((logErr) => console.error('Failed to write activity log for MIS Report:', logErr));

    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Record-Count', String(recordCount));
    return res.send(Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8'));
  } catch (err) {
    console.error('[MisReport] generate error:', err);
    if (!res.headersSent) return res.status(400).json({ status: false, message: err.message });
  }
};
