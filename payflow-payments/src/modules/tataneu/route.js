// routes/tataneu.js
const express = require('express');
const router = express.Router();

const tataneuController = require('./controller');
const auth = require('../../shared/utils/authenticate_order');
const fraudDetection = require('../utils/fraud_detection');
const createOrderValidator = require('../validators/create_order');
const processOrderValidator = require('../validators/process_order');

// 1. Create an intent
router.post('/payment/tataneu_intents', createOrderValidator, auth, tataneuController.createOrder);

// 2. Capture (with fraud check)
router.post(
	'/payment/tataneu_capture',
	processOrderValidator,
	auth.merchant,
	fraudDetection,
	tataneuController.processOrder
);

// 3. Direct capture by ID
router.get('/payment/tataneu_capture/:id', tataneuController.captureOrder);

// 4. Checkout form submission
router.post('/payment/checkout', tataneuController.checkout);

// 5. Checkout redirect (with payment ID)
router.get('/payment/checkout/:paymentid', tataneuController.checkoutOrder);

// 6. Payment confirmation page
router.get('/payment/payment-confirmation/:paymentid', tataneuController.paymentConfirmation);

// 7. Status check (internal)
router.post('/payment/tataneu_statuscheck', tataneuController.statusCheck);

module.exports = router;
