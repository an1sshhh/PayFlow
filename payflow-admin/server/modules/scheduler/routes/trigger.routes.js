/**
 * Scheduler — Manual trigger route
 * Mounted at: /api/scheduler/trigger
 *
 * POST /api/scheduler/trigger/:jobId
 * Fire-and-forget — responds 202 immediately while running async.
 */
const express = require('express');
const router = express.Router();
const ScheduledJob = require('../models/ScheduledJob');
const { runJob, canRun } = require('../engine/ExecutionRunner');
const { getNextRunNumber } = require('../utils/runNumber');
const verifyToken = require('../../../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../../../middleware/crypt');
const AdminLogs = require('../../../models/adminLogs');

router.use(verifyToken);

// ── POST /api/scheduler/trigger/:jobId ──────────────────────────────────────
router.post('/:jobId', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const { jobId } = req.params;
    const job = await ScheduledJob.findOne({ jobId }).lean();
    if (!job) return res.status(404).json({ status: false, message: `Job '${jobId}' not found` });

    if (!canRun(job.handler)) {
      return res.status(400).json({ status: false, message: `Handler '${job.handler}' is no longer available` });
    }

    // Peek at next run number so we can return it synchronously
    const nextRunNumber = await getNextRunNumber(jobId);
    const userId   = req.user?.id || req.user?.email;
    const note     = req.body?.note || 'Manually triggered via API';
    const payload  = req.body?.payload || {};

    // Fire-and-forget — do NOT await
    runJob(job, payload, 'manual', userId, note).catch(err =>
      console.error(`[trigger] Error running job '${jobId}':`, err.message));

    // Record activity log entry for the manual scheduler trigger
    AdminLogs.addLogs({
      module_name: 'ScheduledJob',
      module_label: 'Scheduler',
      action: 'Update',
      action_description: `Manually triggered scheduler job "${job.name || jobId}"`,
      old_data: {},
      new_data: { jobId, handler: job.handler, triggeredBy: 'manual', note },
      created_by: req.user?.id || null,
      created_by_name: req.user?.first_name || '',
      user_role: req.user?.role || '',
      req
    }).catch(logErr => console.error('❌ Failed to write activity log for scheduler trigger:', logErr));

    res.status(202).json({
      status: true,
      message: `Job '${jobId}' triggered`,
      data: { jobId, runNumber: nextRunNumber }
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
