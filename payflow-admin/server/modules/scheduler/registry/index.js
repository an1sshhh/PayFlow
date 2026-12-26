/**
 * Job Registry index — import and register your job handlers here.
 *
 * To add a new job:
 *   1. Create your handler file in ./jobs/<your-job-id>-job.js
 *   2. Add a registry.register() call below
 */
const { registry } = require('./JobRegistry');

const pgpDecryptionJob = require('./jobs/pgp-decryption-job');
const statusCheckJob = require('./jobs/status-check-job');
const txnNotificationJob = require('./jobs/txn-notification-job');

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
