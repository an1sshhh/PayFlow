/**
 * Job Registry index — import and register your job handlers here.
 *
 * To add a new job:
 *   1. Create your handler file in ./jobs/<your-job-id>-job.js
 *   2. Add a registry.register() call below
 */
const { registry } = require('./JobRegistry');

const statusCheckJob = require('./jobs/status-check-job');

registry.register('STATUS_CHECK', statusCheckJob, {
  name: 'Status Check',
  description:
    'Polls status of PENDING/INPROGRESS transactions via the hosted page API ' +
    'every 5 minutes and updates their status accordingly.',
});

module.exports = { registry };
