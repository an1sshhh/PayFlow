/**
 * @fileoverview NI Wrapper Routes - API endpoints for XLS Rewards integration
 * @module NiWrapper/Routes
 */

const { Router } = require('express');

const {
	generateToken,
	// generateExternalToken,
	balanceInquiry,
	pointsRedeem,
	cancelRedemption,
} = require('./controller');

const router = Router();

// OAuth 2.0 Token Generation Route
router.post('/ENBD/oauth/token', generateToken);

// External NI API Gateway Token Generation Route
// router.post('/ENBD/external/token', generateExternalToken);

// XLS Rewards API routes (NOW using mid/password validation instead of JWT)
router.post('/ENBD/balance-inquiry/:txnId', balanceInquiry);
router.post('/ENBD/points-redeem', pointsRedeem);
router.post('/ENBD/cancel-redeem', cancelRedemption);

module.exports = router;
