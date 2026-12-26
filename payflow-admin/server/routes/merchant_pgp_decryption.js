const express = require('express');
const router = express.Router({ mergeParams: true });
const verifyToken = require('../middleware/auth');
const { resEncrypt, reqDecrypt } = require('../middleware/crypt');
const pgpDecryptionController = require('../controllers/pgp-decryption-merchant.controller');

/**
 * PGP Decryption Routes for Merchant
 * All routes follow pattern: /api/merchant/:merchantId/pgp-decryption/*
 * Updated to use new simplified configuration structure
 */

// GET /api/merchant/:merchantId/pgp-decryption
// Fetch PGP decryption configuration for a merchant
router.get('/:merchantId/pgp-decryption', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.getPgpDecryption);

// GET /api/merchant/:merchantId/pgp-configuration
// Fetch PGP decryption configuration for a merchant (alternative endpoint)
router.get('/:merchantId/pgp-configuration', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.getPgpDecryption);

// PUT /api/merchant/:merchantId/pgp-decryption
// Update PGP decryption configuration for a merchant
router.put('/:merchantId/pgp-decryption', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.updatePgpDecryption);

// PUT /api/merchant/:merchantId/pgp-configuration
// Update PGP decryption configuration for a merchant (alternative endpoint)
router.put('/:merchantId/pgp-configuration', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.updatePgpDecryption);

// POST /api/merchant/pgp-decryption/test-service
// Test PGP decryption service (auto-detects merchant)
router.post('/pgp-decryption/test-service', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.testPgpService);

// POST /api/merchant/:merchantId/pgp-decryption/manual-run
// Manually trigger PGP decryption for a merchant
router.post('/:merchantId/pgp-decryption/manual-run', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.manualRunPgpDecryption);

// POST /api/merchant/:merchantId/pgp-decryption/test-source
// Test connection to source SFTP
router.post('/:merchantId/pgp-decryption/test-source', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.testSourceSftpV2);

// POST /api/merchant/:merchantId/pgp-decryption/test-destination
// Test connection to destination SFTP
router.post('/:merchantId/pgp-decryption/test-destination', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.testDestinationSftpV2);

// POST /api/merchant/:merchantId/pgp-decryption/validate-key
// Validate PGP private key
router.post('/:merchantId/pgp-decryption/validate-key', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.validatePgpKey);

// GET /api/merchant/:merchantId/pgp-decryption/logs
// Get execution logs for PGP decryption
router.get('/:merchantId/pgp-decryption/logs', verifyToken, resEncrypt, reqDecrypt, pgpDecryptionController.getPgpExecutionLogs);

module.exports = router;
