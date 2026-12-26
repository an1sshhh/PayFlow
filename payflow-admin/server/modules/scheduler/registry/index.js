/**
 * Job Registry index — import and register your job handlers here.
 *
 * To add a new job:
 *   1. Create your handler file in ./jobs/<your-job-id>-job.js
 *   2. Add a registry.register() call below
 */
const { registry } = require('./JobRegistry');

const enbdReportJob = require('./jobs/enbd-report-job');
const pgpDecryptionJob = require('./jobs/pgp-decryption-job');
const statusCheckJob = require('./jobs/status-check-job');
const txnNotificationJob = require('./jobs/txn-notification-job');
const eodReportJob = require('./jobs/eod-report-job');

registry.register('enbd-report', enbdReportJob, {
  name: 'ENBD Daily Report',
  description:
    'Generates the masked ENBD redemption report, encrypts it via PGP, ' +
    'uploads to ENBD SFTP + secondary SFTP, generates refund report, and sends email notifications.',
});

// Also register under the legacy name so existing DB records with handler='ENBD_REPORT' still work
registry.register('ENBD_REPORT', enbdReportJob, {
  name: 'ENBD Daily Report',
  description:
    'Generates the masked ENBD redemption report, encrypts it via PGP, ' +
    'uploads to ENBD SFTP + secondary SFTP, generates refund report, and sends email notifications.',
});

registry.register('EOD_REPORT', eodReportJob, {
  name: 'EOD Report Email',
  description:
    'Generates End-of-Day settlement report and sends via email. ' +
    'Runs daily report always, weekly on Monday, monthly on 1st.',
});

// Also register under legacy name for existing DB records
registry.register('ENBD_EOD', eodReportJob, {
  name: 'EOD Report Email',
  description:
    'Generates End-of-Day settlement report and sends via email. ' +
    'Runs daily report always, weekly on Monday, monthly on 1st.',
});

registry.register('STATUS_CHECK', statusCheckJob, {
  name: 'Status Check',
  description:
    'Polls status of PENDING/INPROGRESS transactions via the hosted page API ' +
    'every 5 minutes and updates their status accordingly.',
});

registry.register('TXN_NOTIFICATION', txnNotificationJob, {
  name: 'Transaction Notification',
  description:
    'Sends email notifications for transaction status changes based on merchant configuration. ' +
    'Runs every 1 minute and processes orders matching configured statuses.',
});

registry.register('PGP_DECRYPTION', pgpDecryptionJob, {
  name: 'PGP Decryption',
  description:
    'Decrypts PGP encrypted files from source SFTP and uploads decrypted files to destination SFTP. ' +
    'Configuration is loaded dynamically from merchant PGP settings.',
});

module.exports = { registry };
