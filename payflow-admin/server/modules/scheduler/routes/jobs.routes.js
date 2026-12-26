/**
 * Scheduler — Job CRUD routes
 * Mounted at: /api/scheduler/jobs
 */
const express = require('express');
const router = express.Router();
const ScheduledJob = require('../models/ScheduledJob');
const { registry } = require('../registry');
const verifyToken = require('../../../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../../../middleware/crypt');
const AdminLogs = require('../../../models/adminLogs');
const { logChange } = require('../../../utils/auditWrite');

// All scheduler routes require auth
router.use(verifyToken);

// ── GET /api/scheduler/jobs/handlers  (must be before /:jobId) ──────────────
router.get('/handlers', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const handlers = registry.list();
    res.status(200).json({ status: true, data: handlers });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ── GET /api/scheduler/jobs ─────────────────────────────────────────────────
router.get('/', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const page  = Math.max(1, parseInt(req.query.page  || '1', 10));
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '10', 10)));
    const skip  = (page - 1) * limit;

    const [data, total] = await Promise.all([
      ScheduledJob.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
      ScheduledJob.countDocuments()
    ]);

    res.status(200).json({
      status: true,
      data: {
        data,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      }
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ── GET /api/scheduler/jobs/:jobId ──────────────────────────────────────────
router.get('/:jobId', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const job = await ScheduledJob.findOne({ jobId: req.params.jobId }).lean();
    if (!job) return res.status(404).json({ status: false, message: `Job '${req.params.jobId}' not found` });
    res.status(200).json({ status: true, data: job });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ── POST /api/scheduler/jobs ─────────────────────────────────────────────────
router.post('/', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const { jobId, name, triggerType, triggerConfig, handler, merchantId, description, retries, timeoutMs, isEnabled, customDateRange } = req.body;

    // Validate required fields
    if (!jobId || !name || !triggerType || !triggerConfig || !handler) {
      return res.status(400).json({ 
        status: false, 
        message: 'jobId, name, triggerType, triggerConfig and handler are required' 
      });
    }

    // Validate merchantId for PGP_DECRYPTION handler
    if (handler === 'PGP_DECRYPTION' && !merchantId) {
      return res.status(400).json({ 
        status: false, 
        message: 'merchantId is required for PGP_DECRYPTION handler' 
      });
    }

    // Build job data first (needed for both create and upsert)
    const jobData = {
      jobId: jobId.trim(),
      name: name.trim(),
      description: description || '',
      triggerType,
      triggerConfig,
      handler,
      isEnabled: isEnabled !== undefined ? isEnabled : false,
      retries: retries !== undefined ? parseInt(retries) : 0,
      timeoutMs: timeoutMs !== undefined ? parseInt(timeoutMs) : 300000,
      createdBy: req.user?.id || req.user?.email || 'admin'
    };

    // Add merchantId if provided
    if (merchantId) {
      jobData.merchantId = merchantId.trim();
    }

    // Add customDateRange if provided (for ENBD_REPORT handler)
    if (customDateRange && customDateRange.startDate && customDateRange.endDate) {
      jobData.customDateRange = {
        startDate: customDateRange.startDate,
        endDate: customDateRange.endDate
      };
    }

    // Check for duplicate job — if it exists as an auto-synced disabled stub, update it instead
    const exists = await ScheduledJob.findOne({ jobId });
    if (exists) {
      // If the existing job was an auto-created disabled stub OR already exists, allow overwrite
      if (!exists.isEnabled || exists.jobId.startsWith('auto-')) {
        const updatedJob = await ScheduledJob.findOneAndUpdate(
          { jobId },
          { $set: jobData },
          { new: true, runValidators: true }
        ).lean();

        // Live-reload the engine
        const engine = req.app.get('schedulerEngine');
        if (engine) {
          await engine.reload(jobId);
        }

        return res.status(200).json({
          status: true,
          data: updatedJob,
          message: 'Job updated successfully'
        });
      }

      return res.status(409).json({ 
        status: false, 
        message: `A job with jobId '${jobId}' already exists` 
      });
    }

    const job = await ScheduledJob.create(jobData);

    // Live-reload the engine
    const engine = req.app.get('schedulerEngine');
    if (engine) await engine.reload(job.jobId);

    // Record activity log entry for the manual scheduler creation.
    // Note: created_by_email is NOT stored directly — the activity-list UI
    // resolves it via a $lookup on created_by (mst_user _id) in base.controller.js#filter.
    AdminLogs.addLogs({
      module_name: 'ScheduledJob',
      module_label: 'Manual Scheduler',
      module_id: job._id,
      action: 'Create',
      action_description: `Created scheduler job "${job.name}"`,
      old_data: {},
      new_data: { jobId: job.jobId, name: job.name, handler: job.handler, triggerType: job.triggerType },
      created_by: req.user?.id || null,
      created_by_name: req.user?.first_name || '',
      user_role: req.user?.role || '',
      req
    }).catch(logErr => console.error('❌ Failed to write activity log for job creation:', logErr));

    res.status(201).json({ 
      status: true, 
      data: job, 
      message: 'Job created successfully' 
    });
  } catch (err) {
    console.error('❌ Job creation error:', err);
    res.status(500).json({ 
      status: false, 
      message: err.message 
    });
  }
});

// ── PATCH /api/scheduler/jobs/:jobId ────────────────────────────────────────
router.patch('/:jobId', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const { jobId } = req.params;
    
    // Get the current job
    const currentJob = await ScheduledJob.findOne({ jobId }).lean();
    if (!currentJob) {
      return res.status(404).json({ status: false, message: `Job '${jobId}' not found` });
    }

    // Disallow changing jobId via PATCH
    const { jobId: _omit, ...updates } = req.body;

    // Validate merchantId for PGP_DECRYPTION handler
    const targetHandler = updates.handler || currentJob.handler;
    const targetMerchantId = updates.merchantId !== undefined ? updates.merchantId : currentJob.merchantId;
    
    if (targetHandler === 'PGP_DECRYPTION' && !targetMerchantId) {
      return res.status(400).json({ 
        status: false, 
        message: 'merchantId is required for PGP_DECRYPTION handler' 
      });
    }

    // Sanitize updates
    if (updates.merchantId) {
      updates.merchantId = updates.merchantId.trim();
    }
    if (updates.jobId) {
      delete updates.jobId;
    }

    const job = await ScheduledJob.findOneAndUpdate(
      { jobId },
      { $set: updates },
      { new: true, runValidators: true }
    ).lean();

    if (!job) {
      return res.status(404).json({ status: false, message: `Job '${jobId}' not found` });
    }

    const engine = req.app.get('schedulerEngine');
    if (engine) await engine.reload(jobId);

    // Record activity log entry (before→after diff so previous values appear).
    logChange({
      req,
      action: 'Update',
      fallbackName: 'ScheduledJob',
      before: currentJob,
      after: job,
      description: `Updated scheduler job "${job.name || jobId}"`
    });

    res.status(200).json({ 
      status: true, 
      data: job, 
      message: 'Job updated successfully' 
    });
  } catch (err) {
    console.error('❌ Job update error:', err);
    res.status(500).json({ 
      status: false, 
      message: err.message 
    });
  }
});

// ── DELETE /api/scheduler/jobs/:jobId?hard=true ──────────────────────────────
router.delete('/:jobId', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const { jobId } = req.params;
    const hard = req.query.hard === 'true';

    const engine = req.app.get('schedulerEngine');

    if (hard) {
      const job = await ScheduledJob.findOneAndDelete({ jobId });
      if (!job) return res.status(404).json({ status: false, message: `Job '${jobId}' not found` });
      if (engine) await engine.reload(jobId); // stop schedule, won't re-register (deleted)

      logChange({
        req,
        action: 'Delete',
        fallbackName: 'ScheduledJob',
        before: job,
        after: {},
        description: `Deleted scheduler job "${job.name || jobId}"`
      });

      return res.status(200).json({ status: true, message: `Job '${jobId}' permanently deleted` });
    }

    // Soft delete — disable instead
    const existingJob = await ScheduledJob.findOne({ jobId }).lean();
    if (!existingJob) return res.status(404).json({ status: false, message: `Job '${jobId}' not found` });

    const job = await ScheduledJob.findOneAndUpdate(
      { jobId },
      { $set: { isEnabled: false } },
      { new: true }
    ).lean();

    if (engine) await engine.reload(jobId);

    logChange({
      req,
      action: 'Deactivate',
      fallbackName: 'ScheduledJob',
      before: existingJob,
      after: job,
      description: `Disabled scheduler job "${job.name || jobId}"`
    });

    res.status(200).json({ status: true, data: job, message: `Job '${jobId}' disabled` });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

// ── PATCH /api/scheduler/jobs/:jobId/toggle ─────────────────────────────────
router.patch('/:jobId/toggle', resEncrypt, reqDecrypt, async (req, res) => {
  try {
    const { jobId } = req.params;
    const current = await ScheduledJob.findOne({ jobId }).lean();
    if (!current) return res.status(404).json({ status: false, message: `Job '${jobId}' not found` });

    const job = await ScheduledJob.findOneAndUpdate(
      { jobId },
      { $set: { isEnabled: !current.isEnabled } },
      { new: true }
    ).lean();

    const engine = req.app.get('schedulerEngine');
    if (engine) await engine.reload(jobId);

    logChange({
      req,
      action: job.isEnabled ? 'Activate' : 'Deactivate',
      fallbackName: 'ScheduledJob',
      before: current,
      after: job,
      description: `${job.isEnabled ? 'Enabled' : 'Disabled'} scheduler job "${job.name || jobId}"`
    });

    res.status(200).json({
      status: true,
      data: job,
      message: `Job '${jobId}' ${job.isEnabled ? 'enabled' : 'disabled'}`
    });
  } catch (err) {
    res.status(500).json({ status: false, message: err.message });
  }
});

module.exports = router;
