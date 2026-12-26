const express = require('express');
const PQueue = require('p-queue').default;

const payout_controller = require('./controller');
const payout_transaction_validator = require('./payout_transaction');
const { rsaExpressMiddleware, rsaDecryptRequest, rsaEncryptResponse } = require('../../shared/middleware/rsaExpress');
const auth = require('../../shared/utils/authenticate_order');
const { merchant } = require('../../shared/utils/authenticate_order');
const { validatePayout, validateMerchant, validateBeneficiaryAccount } = require('./validatePayout');
const { validateCibRegistration } = require('./validateCib');
const Merchant = require('../../database/models/merchant');
let router = express.Router();
const queue = new PQueue({ concurrency: 2 });

function queueMiddleware(handler) {
	return (req, res, next) => {
		// Enqueue the handler execution. Ensure the handler's return value is
		// treated as a promise so p-queue can track it. Forward any errors
		// to Express via `next`.
		queue.add(() => Promise.resolve(handler(req, res, next))).catch(next);
	};
}

function _normalizeKey(raw) {
	if (raw == null) return undefined;
	const s = typeof raw === 'string' ? raw : String(raw);
	return s.replace(/\\n/g, '\n').replace(/(?:^'|'$)/g, '');
}

// Attach merchant-specific RSA keys (if present) to `req.merchantKeys` so
// downstream encryption/decryption middleware can use them.
async function attachMerchantKeys(req, res, next) {
	try {
		const mid = req.headers?.mid;
		if (!mid) return next();
		const m = await Merchant.findOne({ mid, status: 'A' }, { payout_rsa_private_key: 1, payout_rsa_public_key: 1 }).lean();
		if (!m) return next();
		req.merchantKeys = {
			privateKey: _normalizeKey(m.payout_rsa_private_key),
			publicKey: _normalizeKey(m.payout_rsa_public_key),
		};
		return next();
	} catch (err) {
		console.error('attachMerchantKeys error:', err);
		return next();
	}
}

router.post('/payout/transfer', attachMerchantKeys, rsaDecryptRequest, rsaEncryptResponse, validatePayout, validateMerchant, queueMiddleware(payout_controller.createPayout));

router.get('/payout/merchant/checkBalance', payout_controller.checkMerchantBalance);
router.post('/payout/merchant/checkLastTransactions', auth.merchant, payout_controller.checkLastTransactions);

router.post('/payout/createContact', attachMerchantKeys, rsaDecryptRequest, payout_controller.createContact);
router.get('/payout/fetchAllContacts', payout_controller.fetchContacts);
router.get('/payout/fetchContactByID/:id', payout_controller.fetchContactByID);
router.post('/payout/createFundBankAccount', payout_controller.createFundBankAccount);
router.post('/payout/createFundCardAccount', payout_controller.createFundCardAccount);
router.post('/payout/createFundVPAaccount', payout_controller.createFundVPAaccount);
router.get('/payout/fetchAllFundAccounts', payout_controller.fetchAllFundAccounts);
router.get('/payout/fetchFundAccByID/:id', payout_controller.fetchFundAccByID);
router.post('/payout/createPayoutVPAaccount', payout_controller.createPayoutVPAaccount);
router.get('/payout/fetchAllPayouts', payout_controller.fetchAllPayouts);
router.get('/payout/fetchPayoutByID/:id', payout_controller.fetchPayoutByID);
router.post('/payout/cancelQueuedPayouts', payout_controller.cancelQueuedPayouts);
router.post('/payout/check-status/:id', payout_controller.checkPayoutStatus);
router.post('/payout/status', rsaDecryptRequest, rsaEncryptResponse, merchant, payout_controller.checkPayoutStatus);
router.post('/payout/process/:id', payout_controller.processPayout);
router.post('/payout/process/update-status/:id', payout_controller.payoutProcessStatus);
router.post('/payout/createBeneficiaryAccount', validateBeneficiaryAccount, payout_controller.createBeneficiaryAccount);
router.post('/payout/cib/register', validateCibRegistration, payout_controller.cibRegister);
router.post('/payout/beneficiary/status', payout_controller.checkBeneficiaryStatus);
router.post('/beneficiary/status', payout_controller.checkBeneficiaryStatus);
router.post('/payout/encryption', payout_controller.encryptionPayoutData);
router.post('/payout/decryption', payout_controller.decryptionPayoutData);

// Test endpoint to generate payout hash using provided merchant config and payload
router.post('/payout/hashgenerate', payout_controller.generatePayoutHash);


module.exports = router;
