const express = require('express');
const router = express.Router();
const pgpMerchantController = require('../controllers/pgp-decryption-merchant.controller');
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');

// All routes require authentication + encryption middleware
router.use(verifyToken);

/**
 * GET /api/merchant/:merchantId/pgp-configuration
 * Retrieve PGP decryption configuration for a merchant (extended endpoint)
 */
router.get(
  '/:merchantId/pgp-configuration',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.getPgpDecryption
);

/**
 * PUT /api/merchant/:merchantId/pgp-configuration
 * Update PGP decryption configuration for a merchant (extended endpoint)
 */
router.put(
  '/:merchantId/pgp-configuration',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.updatePgpDecryption
);

/**
 * GET /api/merchant/:merchantId/pgp-decryption
 * Retrieve PGP decryption configuration for a merchant
 */
router.get(
  '/:merchantId/pgp-decryption',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.getPgpDecryption
);

/**
 * PUT /api/merchant/:merchantId/pgp-decryption
 * Update PGP decryption configuration for a merchant
 */
router.put(
  '/:merchantId/pgp-decryption',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.updatePgpDecryption
);

/**
 * POST /api/merchant/:merchantId/pgp/manual-run
 * Trigger manual PGP decryption execution (v2 endpoint)
 */
router.post(
  '/:merchantId/pgp/manual-run',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.manualRunPgpDecryptionV2
);

/**
 * POST /api/merchant/:merchantId/pgp-decryption/manual-run
 * Trigger manual PGP decryption execution
 */
router.post(
  '/:merchantId/pgp-decryption/manual-run',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.manualRunPgpDecryption
);

/**
 * POST /api/merchant/:merchantId/pgp/test-source
 * Test source SFTP connection (v2 endpoint)
 */
router.post(
  '/:merchantId/pgp/test-source',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.testSourceSftpV2
);

/**
 * POST /api/merchant/:merchantId/pgp/test-destination
 * Test destination SFTP connection (v2 endpoint)
 */
router.post(
  '/:merchantId/pgp/test-destination',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.testDestinationSftpV2
);

/**
 * POST /api/merchant/:merchantId/pgp/validate-key
 * Validate PGP private key (v2 endpoint)
 */
router.post(
  '/:merchantId/pgp/validate-key',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.validatePgpKey
);

/**
 * GET /api/merchant/:merchantId/pgp/logs
 * Retrieve execution logs for PGP decryption (v2 endpoint)
 */
router.get(
  '/:merchantId/pgp/logs',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.getPgpExecutionLogsV2
);

/**
 * POST /api/merchant/:merchantId/pgp-decryption/test-source
 * Test source SFTP connection
 */
router.post(
  '/:merchantId/pgp-decryption/test-source',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.testSourceSftp
);

/**
 * POST /api/merchant/:merchantId/pgp-decryption/test-destination
 * Test destination SFTP connection
 */
router.post(
  '/:merchantId/pgp-decryption/test-destination',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.testDestinationSftp
);

/**
 * GET /api/merchant/:merchantId/pgp-decryption/logs
 * Retrieve execution logs for PGP decryption
 */
router.get(
  '/:merchantId/pgp-decryption/logs',
  resEncrypt,
  reqDecrypt,
  pgpMerchantController.getPgpExecutionLogs
);

module.exports = router;
