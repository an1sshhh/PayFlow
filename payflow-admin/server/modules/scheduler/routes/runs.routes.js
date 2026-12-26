/**
 * Scheduler — Job Run history routes
 * Mounted at: /api/scheduler/runs
 */
const express = require('express');
const router = express.Router();
const JobRun = require('../models/JobRun');
const verifyToken = require('../../../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../../../middleware/crypt');

router.use(verifyToken);

// ── GET /api/scheduler/runs  (paginated, filterable) ────────────────────────
router.get('/', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const page   = Math.max(1, parseInt(req.query.page  || '1', 10));
    const limit  = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10)));
    const skip   = (page - 1) * limit;

    const filter = {};
    if (req.query.jobId)       filter.jobId       = req.query.jobId;
    if (req.query.status)      filter.finalStatus  = req.query.status;
    if (req.query.triggeredBy) filter.triggeredBy  = req.query.triggeredBy;

    const [data, total] = await Promise.all([
      JobRun.find(filter).sort({ startedAt: -1 }).skip(skip).limit(limit).lean(),
      JobRun.countDocuments(filter)
    ]);

    res.status(200).json({
      status: true,
      data: {
        data,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
      }
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ── GET /api/scheduler/runs/job/:jobId  (all runs for a specific job) ────────
router.get('/job/:jobId', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit || '50', 10)));
    const runs  = await JobRun.find({ jobId: req.params.jobId })
      .sort({ startedAt: -1 })
      .limit(limit)
      .lean();

    res.status(200).json({ status: true, data: { data: runs, total: runs.length } });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ── GET /api/scheduler/runs/:runId ──────────────────────────────────────────
router.get('/:runId', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const run = await JobRun.findById(req.params.runId).lean();
    if (!run) return res.status(404).json({ status: false, message: 'Run not found' });
    res.status(200).json({ status: true, data: run });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ── GET /api/scheduler/runs/:runId/steps ────────────────────────────────────
router.get('/:runId/steps', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const run = await JobRun.findById(req.params.runId).select('steps').lean();
    if (!run) return res.status(404).json({ status: false, message: 'Run not found' });
    res.status(200).json({ status: true, data: run.steps });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
