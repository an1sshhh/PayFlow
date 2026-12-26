/**
 * Scheduler Module — Entry Point
 *
 * Usage in server/app.js (inside the db.once('open') callback):
 *
 *   const { initScheduler, schedulerRouter } = require('./modules/scheduler');
 *   await initScheduler(app);
 *   app.use('/api/scheduler', schedulerRouter);
 */
const express = require('express');
const { registry } = require('./registry');
const { SchedulerEngine } = require('./engine/SchedulerEngine');

const jobsRouter    = require('./routes/jobs.routes');
const runsRouter    = require('./routes/runs.routes');
const triggerRouter = require('./routes/trigger.routes');

const schedulerRouter = express.Router();

schedulerRouter.use('/jobs',    jobsRouter);
schedulerRouter.use('/runs',    runsRouter);
schedulerRouter.use('/trigger', triggerRouter);

/**
 * Initialise the scheduler module:
 * 1. syncToDB — ensures every registered handler has a DB stub
 * 2. Boots the SchedulerEngine (loads enabled jobs, starts missed-job scanner)
 * 3. Attaches engine to the Express app for access inside route handlers
 *
 * @param {import('express').Application} app
 */
async function initScheduler(app) {
  try {
    
    // NOTE: syncToDB removed — jobs should only be created manually by users via the UI.
    // Handlers are registered in-memory and available for user-created jobs.

    // One-time migration: fix jobs with insufficient timeout (30s → 5min)
    const ScheduledJob = require('./models/ScheduledJob');
    await ScheduledJob.updateMany(
      { timeoutMs: { $lte: 30000 } },
      { $set: { timeoutMs: 300000 } }
    );

    // Boot the engine
    const engine = new SchedulerEngine();
    await engine.boot();

    // Make engine available to route handlers via app.get('schedulerEngine')
    app.set('schedulerEngine', engine);


    // Graceful shutdown
    const shutdown = () => {
      engine.stopAll();
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT',  shutdown);

    return engine;
  } catch (err) {
    console.error('[Scheduler] ❌ Failed to initialize:', err.message, err.stack);
    // Non-fatal — server continues, scheduler just won't run
    return null;
  }
}

module.exports = { initScheduler, schedulerRouter };
