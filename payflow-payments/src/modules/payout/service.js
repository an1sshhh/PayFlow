const crypto = require('crypto');
const { json } = require('stream/consumers');

const axios = require('axios');
const { response } = require('express');
const mongoose = require('mongoose');

const { getActiveLimit, getRemainingBalance, consumeLimit } = require('./loadLimitService');
const integration_pipe = require('./payout.js');
const { extraLogger } = require('../..//shared/utils/logger.js');
const acquirers = require('../../../src/database/models/acquirer');
const config = require('../../config.js');
const { rsa_private_key, rsa_public_key } = require('../../config.js');
const order_dbo = require('../../database/dbo/orderDBO.js');
const contact = require('../../database/models/contact');
const ip_whitelisting = require('../../database/models/ipWhitelisting');
const merchant = require('../../database/models/merchant');
const payment_ledger = require('../../database/models/paymentLedger');
const beneficiaryModel = require('../../database/models/payoutBankAccountModel.js');
const payout_order_model = require('../../database/models/payoutOrderModel');
const status_codes = require('../../database/models/statusCode.js');
const webhook_payout = require('../../database/models/webhookPayout');
const webhook_payout_data = require('../../database/models/webhookPayoutData');
const { rsaEncryptMiddleware, rsaDecryptMiddleware } = require('../../shared/middleware/rsaCrypto.js');
const ordstatus = require('../../shared/utils/orderStatus');
const { HttpStatus, HttpStatusMessages } = require('../../types/enums/httpStatusCode.js');
const { AcquirerFactory } = require('../payment/acquirers/AcquirerFactory.js');
const { StepStatus } = require('../payout/payoutStepStatus.js');

function _limitErrorResponse(status, message, merchant_order_token, merchantCtx, stepStatus) {
	return {
		response: { status: false, message },
		statusCode: 403,
		message,
		data: { status, message },
		order: { merchant_order_token, merchant: merchantCtx },
		stepStatus,
	};
}

async function _markOrderFailed(merchant_order_token, message) {
	try {
		await payout_order_model.updateOne(
			{ trans_id: merchant_order_token },
			{ $set: { trans_id: merchant_order_token, status: 'FAIL', message } },
			{ upsert: true }
		);
	} catch (_) { }
}

async function _checkDuplicate(req, merchant_info, headers) {
	const dup = await payout_order_model
		.findOne({ merchant_order_token: req.data.merchant_order_token, 'merchant.id': merchant_info._id })
		.lean();
	if (!dup) return null;
	return {
		response: { status: false, message: 'Duplicate request' },
		statusCode: HttpStatus.NOT_ACCEPTABLE,
		message: HttpStatusMessages[HttpStatus.NOT_ACCEPTABLE],
		data: { error: 'Duplicate Request' },
		order: {
			_id: dup._id,
			merchant_order_token: dup.merchant_order_token,
			merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
			status: dup.status,
			message: dup.message,
			amount: dup.amount,
			currency: dup.curr_code,
		},
		stepStatus: StepStatus.CREATE_DUPLICATE_ORDER,
	};
}

async function _resolveBeneficiary(req, merchant_info, headers) {
	if (!req.data.transferDetails?.bid) return null;

	const beneficiary_data = await beneficiaryModel
		.findOne({
			beneficiaryRefId: req.data.transferDetails.bid,
			type: req.data.transferDetails.type,
		})
		.lean();

	if (!beneficiary_data) {
		return {
			response: { status: false, message: 'Beneficiary Not Found' },
			statusCode: 400,
			message: 'Beneficiary Not Found',
			data: { status: 'NOT_FOUND', message: 'Beneficiary Not Found' },
			order: {
				merchant_order_token: req.data.merchant_order_token,
				merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
			},
			stepStatus: StepStatus.BENEFICIARY_ORDER_NOT_FOUND,
		};
	}

	const createdAt = beneficiary_data.createdAt || beneficiary_data._id?.getTimestamp?.();
	if (createdAt) {
		const ACTIVATION_WINDOW = 30;
		const minutesSince = Math.floor((Date.now() - new Date(createdAt).getTime()) / 60000);
		if (minutesSince < ACTIVATION_WINDOW) {
			return {
				response: { status: false, message: 'Beneficiary not yet active' },
				statusCode: 403,
				message: 'Beneficiary not yet active',
				data: {
					status: 'BENEFICIARY_NOT_ACTIVE',
					message: `Beneficiary becomes active ${ACTIVATION_WINDOW} minutes after creation. Please wait ${ACTIVATION_WINDOW - minutesSince} more minutes.`,
				},
				order: {
					merchant_order_token: req.data.merchant_order_token,
					merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
				},
				stepStatus: StepStatus.BENEFICIARY_NOT_ACTIVE,
			};
		}
	}

	if (req.data.transferDetails.type === 'Bank') {
		req.data.transferDetails.account_number = beneficiary_data.beneficiary_account_no;
		req.data.transferDetails.ifsc_code = beneficiary_data.ifsc;
		req.data.transferDetails.beneficiary_name = beneficiary_data.beneficiary_name;
	} else if (req.data.transferDetails.type === 'UPI') {
		req.data.transferDetails.payee_va = beneficiary_data.vpa;
		req.data.transferDetails.beneficiary_name = beneficiary_data.beneficiary_name;
	}

	return null;
}

function _validatePayoutEnabled(merchant_info, req, headers) {
	if (!merchant_info || merchant_info.allow_payout !== true) {
		return {
			response: { status: false, message: 'Merchant payout is disabled' },
			statusCode: 403,
			message: 'Merchant payout is disabled',
			data: { status: 'MRT_PAYOUT_DISABLED', message: 'Merchant payout is disabled' },
			order: {
				merchant_order_token: req.data.merchant_order_token,
				merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
			},
			stepStatus: StepStatus.MERCHANT_PAYOUT_DISABLED,
		};
	}
	return null;
}

function _validatePayoutMode(merchant_info, req, headers) {
	const requestedMode = (req.data.transferDetails?.mode || '').toString().toUpperCase();
	const MODE_MAP = { UPI: 'upis', NEFT: 'neft', IMPS: 'imps', RTGS: 'rtgs' };
	const svcKey = MODE_MAP[requestedMode];
	const payoutServices = merchant_info.payout_services || {};
	if (svcKey && Boolean(payoutServices[svcKey]?.selected) !== true) {
		return {
			response: { status: false, message: `Merchant Service unavailable for ${requestedMode} transfers` },
			statusCode: 503,
			message: `Merchant Service unavailable for ${requestedMode} transfers`,
			data: { status: 'MRT_SERVICE_DISABLED', message: `Merchant Service unavailable for ${requestedMode} transfers` },
			order: {
				merchant_order_token: req.data.merchant_order_token,
				merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
			},
			stepStatus: StepStatus.MERCHANT_SERVICE_DISABLED,
		};
	}
	return null;
}

async function _validateAcquirer(merchant_data, req, merchant_info, headers) {
	const requestedModeAcq = (req.data.transferDetails?.mode || '').toString().toUpperCase();
	if (!requestedModeAcq) return null;
	try {
		const payoutAcqEntries = Array.isArray(merchant_data.payout_acquirers) ? merchant_data.payout_acquirers : [];
		const acqIds = payoutAcqEntries.map((e) => e.status).filter(Boolean);
		if (!acqIds.length) {
			return {
				response: { status: false, message: 'Merchant acquirer is not configured or disabled' },
				statusCode: 503,
				message: 'Merchant acquirer is not configured or disabled',
				data: { status: 'MERCHANT_ACQUIRER_DISABLED', message: 'Merchant acquirer is not configured or disabled.' },
				order: {
					merchant_order_token: req.data.merchant_order_token,
					merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
				},
				stepStatus: StepStatus.MERCHANT_ACQUIRER_DISABLED,
			};
		}
	} catch (e) {
		return {
			response: { status: false, message: 'Acquirer availability check failed' },
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
			data: {
				status: 'ACQUIRER_AVAILABILITY_CHECK_FAILED',
				message: 'Acquirer availability check failed',
				error: e.message || String(e),
			},
			order: {
				merchant_order_token: req.data.merchant_order_token,
				merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
			},
			stepStatus: StepStatus.PROCESS_ORDER_FAILED,
		};
	}
	return null;
}

async function _checkWindowLimits(wouldExceedWindowAmount, wouldExceedWindowCount, req, merchant_info, headers) {
	const mot = req.data.merchant_order_token;
	const mctx = { id: merchant_info._id, name: merchant_info.name, mid: headers.mid };
	if (wouldExceedWindowAmount && wouldExceedWindowCount) {
		const msg = 'Merchant transaction amount and count limit exceeded for current window';
		await _markOrderFailed(mot, msg);
		return _limitErrorResponse(
			'MERCHANT_PAYOUT_TRANSACTION_WINDOW_LIMIT_EXCEEDED',
			msg,
			mot,
			mctx,
			StepStatus.MERCHANT_PAYOUT_TRANSACTION_WINDOW_LIMIT_EXCEEDED
		);
	}
	if (wouldExceedWindowAmount) {
		const msg = 'Merchant transaction amount limit exceeded for current window';
		await _markOrderFailed(mot, msg);
		return _limitErrorResponse(
			'MERCHANT_PAYOUT_TRANSACTION_AMOUNT_LIMIT_EXCEEDED',
			msg,
			mot,
			mctx,
			StepStatus.MERCHANT_PAYOUT_TRANSACTION_AMOUNT_LIMIT_EXCEEDED
		);
	}
	if (wouldExceedWindowCount) {
		const msg = 'Merchant transaction count limit exceeded for current window';
		await _markOrderFailed(mot, msg);
		return _limitErrorResponse(
			'MERCHANT_PAYOUT_TRANSACTION_COUNT_LIMIT_EXCEEDED',
			msg,
			mot,
			mctx,
			StepStatus.MERCHANT_PAYOUT_TRANSACTION_COUNT_LIMIT_EXCEEDED
		);
	}
	return null;
}

async function _checkCumulativeLimits(activeRule, req, merchant_info, headers) {
	const wouldExceedAmount = activeRule.amount && activeRule.amountUsed + req.data.amount > activeRule.amount;
	const wouldExceedCount = activeRule.count && activeRule.txnCountUsed + 1 > activeRule.count;
	if (!wouldExceedAmount && !wouldExceedCount) return null;

	let message;
	if (wouldExceedAmount && wouldExceedCount) {
		message = 'Merchant cumulative transaction amount and count limit exceeded';
	} else if (wouldExceedAmount) {
		message = 'Merchant cumulative transaction amount limit exceeded';
	} else {
		message = 'Merchant cumulative transaction count limit exceeded';
	}

	await _markOrderFailed(req.data.merchant_order_token, message);
	return _limitErrorResponse(
		'MERCHANT_PAYOUT_TRANSACTION_CUMULATIVE_LIMIT_EXCEEDED',
		message,
		req.data.merchant_order_token,
		{ id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
		StepStatus.MERCHANT_PAYOUT_TRANSACTION_CUMULATIVE_LIMIT_EXCEEDED
	);
}

async function _checkLimits(activeRule, req, merchant_info, headers, order, reqId) {
	if (!['DAILY', 'WEEKLY', 'CUSTOM'].includes(activeRule.frequency)) return null;

	await extraLogger(reqId, order, { paymentMode: req.data.transferDetails?.mode }, 'GET_REMAINING_BALANCE_REQ');
	const balance = await getRemainingBalance({
		merchant_id: merchant_info._id,
		paymentMode: req.data.transferDetails?.mode,
	});
	await extraLogger(reqId, order, { balance }, 'GET_REMAINING_BALANCE_RES');

	if (balance) {
		const windowResult = await _checkWindowLimits(
			balance.remainingAmount < req.data.amount,
			balance.remainingCount < 1,
			req,
			merchant_info,
			headers
		);
		if (windowResult) return windowResult;
	}

	return _checkCumulativeLimits(activeRule, req, merchant_info, headers);
}

async function _runIntegration(reqId, order, merchant_data, merchant_info, headers) {
	try {
		const result = await integration_pipe.payout_order(reqId, order, merchant_data, merchant_info);
		return { result };
	} catch (e) {
		await payout_order_model.updateOne(
			{ _id: order._id },
			{ process_status: 'PROCESSED', status: 'FAIL', message: 'Integration error' }
		);
		return {
			error: {
				response: { status: false, message: 'Acquirer integration failed' },
				statusCode: HttpStatus.BAD_GATEWAY,
				message: HttpStatusMessages[HttpStatus.BAD_GATEWAY],
				data: {
					status: 'ACQUIRER_INTEGRATION_FAILED',
					message: 'Acquirer integration failed',
					error: e.message || String(e),
				},
				order: {
					_id: order._id,
					merchant_order_token: order.merchant_order_token,
					merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
					status: 'FAIL',
					message: 'Integration error',
					amount: order.amount,
					currency: order.curr_code,
				},
				stepStatus: StepStatus.PROCESS_ORDER_FAILED,
			},
		};
	}
}

async function _checkIntegrationStatus(reqId, order, merchant_data, merchant_info, acquirer_data) {
	const clone_order = { ...JSON.parse(JSON.stringify(order)), ...(acquirer_data || {}) };
	clone_order._id = new mongoose.Types.ObjectId(clone_order._id);
	let intgr_status;
	try {
		intgr_status = await integration_pipe.payout_check_status({
			reqId,
			order: clone_order,
			merchant_data,
			merchant_info,
		});
	} catch (e) {
		intgr_status = { status: 'PENDING', message: e.message || 'Status check failed' };
	}
	if (!intgr_status || intgr_status.status == null) intgr_status = { ...(intgr_status || {}), status: 'PENDING' };
	return { intgr_status, clone_order };
}

async function _dispatchWebhook(merchant_data, order, status_resp) {
	if (!merchant_data?.webhook_payout?.url) return;
	const webhk_data = await new webhook_payout({ orders: 1, status: 'INPROGRESS' }).save();
	delete status_resp.integration_response;
	const respdata = { ...JSON.parse(JSON.stringify(status_resp)), orderId: status_resp.reference_id };
	try {
		const webhook_resp = await axios.post(merchant_data.webhook_payout.url, respdata, { timeout: 10000 });
		await new webhook_payout_data({
			order_id: order.trans_id,
			data: respdata,
			prev_status: { status: order.status },
			webhook_resp: webhook_resp.data,
			webhook_id: webhk_data._id,
			status: true,
		}).save();
	} catch (e) {
		await new webhook_payout_data({
			order_id: order.trans_id,
			data: respdata,
			prev_status: { status: order.status },
			webhook_resp: e.message,
			webhook_id: webhk_data._id,
			status: false,
		}).save();
	}
	await webhook_payout.updateOne({ _id: webhk_data._id }, { status: 'FINISHED' });
}

async function createPayoutService(req) {
	try {
		const { reqId, headers } = req;
		const merchant_info = await merchant
			.findOne({ mid: headers.mid }, { _id: 1, name: 1, allow_payout: 1, payout_services: 1, mid: 1 })
			.lean();

		const dupResult = await _checkDuplicate(req, merchant_info, headers);
		if (dupResult) return dupResult;

		const beneResult = await _resolveBeneficiary(req, merchant_info, headers);
		if (beneResult) return beneResult;

		req.data.request_ip = req.ip;
		req.data.merchant = { id: merchant_info._id, name: merchant_info.name };

		const payoutEnabledResult = _validatePayoutEnabled(merchant_info, req, headers);
		if (payoutEnabledResult) return payoutEnabledResult;

		const modeResult = _validatePayoutMode(merchant_info, req, headers);
		if (modeResult) return modeResult;

		const [merchant_data] = await Promise.all([
			merchant.findById(merchant_info._id, { _id: 1, payout_acquirers: 1, webhook_payout: 1 }).lean(),
			payment_ledger
				.findOne({ merchant_id: merchant_info._id }, { balance: 1 })
				.sort({ createdAt: -1, _id: -1 })
				.lean(),
		]);

		const acqResult = await _validateAcquirer(merchant_data, req, merchant_info, headers);
		if (acqResult) return acqResult;

		await extraLogger(
			reqId,
			{
				merchant: { mid: headers.mid, id: merchant_info._id, name: merchant_info.name },
				merchant_order_token: req.data.merchant_order_token,
			},
			{ paymentMode: req.data.transferDetails?.mode },
			'GET_ACTIVE_LIMIT_REQ'
		);
		const activeRule = await getActiveLimit(merchant_info._id, req.data.transferDetails?.mode);
		await extraLogger(
			reqId,
			{
				merchant: { mid: headers.mid, id: merchant_info._id, name: merchant_info.name },
				merchant_order_token: req.data.merchant_order_token,
			},
			{ activeRule },
			'GET_ACTIVE_LIMIT_RES'
		);

		if (!activeRule) {
			return {
				response: { status: false, message: 'Merchant payout limit is not set' },
				statusCode: 403,
				message: 'Merchant payout limit is not set',
				data: { status: 'MERCHANT_PAYOUT_LIMIT_NOT_SET', message: 'Merchant payout limit is not set.' },
				order: {
					merchant_order_token: req.data.merchant_order_token,
					merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
				},
				stepStatus: StepStatus.MERCHANT_PAYOUT_LIMIT_NOT_SET,
			};
		}

		const order = await new payout_order_model(req.data).save();

		const limitResult = await _checkLimits(activeRule, req, merchant_info, headers, order, reqId);
		if (limitResult) return limitResult;

		const amount = Number(req.data.amount) || 0;
		await extraLogger(
			reqId,
			order,
			{ merchant_id: merchant_info._id, paymentMode: req.data.transferDetails?.mode, amount },
			'CONSUME_LIMIT_REQ'
		);
		const usage = await consumeLimit({
			merchant_id: merchant_info._id,
			paymentMode: req.data.transferDetails?.mode,
			amount,
			order: { merchant_name: merchant_info.name, transaction_id: order.trans_id },
		});
		await extraLogger(reqId, order, { usage }, 'CONSUME_LIMIT_RES');

		if (usage.status === false) {
			return {
				response: { status: false, message: usage.message },
				statusCode: 403,
				message: usage.message,
				data: { status: 'MERCHANT_PAYOUT_TRANSACTION_CONSUME_LIMIT', message: usage.message },
				order: {
					merchant_order_token: req.data.merchant_order_token,
					merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
				},
				stepStatus: StepStatus.MERCHANT_PAYOUT_TRANSACTION_CONSUME_LIMIT,
			};
		}

		const { result: integration_resp, error: integrationError } = await _runIntegration(
			reqId,
			order,
			merchant_data,
			merchant_info,
			headers
		);
		if (integrationError) return integrationError;

		const { intgr_status, clone_order } = await _checkIntegrationStatus(
			reqId,
			order,
			merchant_data,
			merchant_info,
			integration_resp.acquirer_data
		);
		const order_status = await getStatus({ intgr_status, order: clone_order });

		await payout_order_model.updateOne(
			{ _id: order._id },
			{
				process_status: 'PROCESSED',
				status: order_status.status,
				acqtxnid: intgr_status?.id || intgr_status?.orderId || '',
				message: order_status.message,
				supplier_message: intgr_status?.message || '',
			}
		);

		const status_order = await order_dbo.checkMessage(order_status);
		const status_resp = await ordstatus.payOutStatusCheck(order_status, status_order, intgr_status);

		await _dispatchWebhook(merchant_data, order, status_resp);

		return {
			response: {
				status: true,
				message: status_resp?.response?.message || '',
				amount: Number(order.amount) || 0,
				currency: order.curr_code || 'INR',
				trans_id: order.trans_id,
				acqtxnid: intgr_status?.id || intgr_status?.orderId || '',
			},
			statusCode: HttpStatus.OK,
			message: HttpStatusMessages[HttpStatus.OK],
			data: {
				status: true,
				message: status_resp?.response?.message || '',
				amount: Number(order.amount) || 0,
				currency: order.curr_code || 'INR',
				trans_id: order.trans_id,
				acqtxnid: intgr_status?.id || intgr_status?.orderId || '',
			},
			order: {
				_id: order._id,
				merchant_order_token: order.merchant_order_token,
				merchant: { id: merchant_info._id, name: merchant_info.name, mid: headers.mid },
				status: order_status.status,
				message: order_status.message,
				amount: order.amount,
				currency: order.curr_code,
			},
			stepStatus: StepStatus.PAYOUT_COMPLETED,
		};
	} catch (err) {
		return {
			response: { status: false, message: err.message || 'Error creating payout' },
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: HttpStatusMessages[HttpStatus.INTERNAL_SERVER_ERROR],
			data: { status: 'CREATE_PAYOUT_FAILED', message: err.message || 'Error creating payout' },
			order: {
				merchant_order_token: req?.data?.merchant_order_token,
				merchant: { mid: req?.headers?.mid },
			},
			stepStatus: StepStatus.PROCESS_ORDER_FAILED,
		};
	}
}

function formatDateTime(d) {
	if (!d) return null;
	const dt = new Date(d);
	const pad = (n) => String(n).padStart(2, '0');
	const day = pad(dt.getDate());
	const month = pad(dt.getMonth() + 1);
	const year = dt.getFullYear();
	const hours = pad(dt.getHours());
	const minutes = pad(dt.getMinutes());
	const seconds = pad(dt.getSeconds());
	return `${day}-${month}-${year} ${hours}:${minutes}:${seconds}`;
}

async function processPayoutService(req) {
	const order = await payout_order_model.findById(new mongoose.Types.ObjectId(req.params.id.toString()));
	if (!order) {
		return { status: false, message: 'Order not found' };
	}

	if (order.process_status == 'PROCESSED') {
		return { status: false, message: 'Order is already processed' };
	}

	const ledger_duplicate = await payment_ledger.findOne({
		transaction_id: order.trans_id,
		status: { $in: ['HOLD', 'SUCCESS'] },
	});

	if (ledger_duplicate) {
		return { status: false, message: 'Order is already processed or inprogress' };
	}

	const current_balance = await payment_ledger
		.find({
			merchant_id: order.merchant.id,
		})
		.sort({ createdAt: -1, _id: -1 })
		.limit(1);
	let balance = 0;
	try {
		if (current_balance?.length) {
			balance = JSON.parse(JSON.stringify(current_balance))[0].balance;
		}
	} catch (err) { }

	balance = balance || 0;
	if (balance < Number(order.amount) / 100) {
		await payout_order_model.updateOne({ _id: order._id }, { process_status: 'PROCESSED' });
		return { status: 'INSUFFICIENT_BALANCE', message: 'Insufficient balance' };
	}

	let merchant_data = await merchant.findById(order.merchant.id, {
		_id: 1,
		name: 1,
		allow_payout: 1,
		allow_payin: 1,
		payout_services: 1,
		payout_acquirers: 1,
		webhook_payout: 1,
	});
	const ledger = {
		merchant: order.merchant.name,
		merchant_id: order.merchant.id,
		payment_type: 'DR',
		amount: Number(order.amount),
		transaction_id: order.trans_id,
		ballance: '',
		status: 'HOLD',
		message: 'Amount on Hold',
	};
	const pay_ledger = await new payment_ledger(ledger).save();
	const integration_resp = await integration_pipe.payout_order(order, merchant_data);

	let clone_order = JSON.parse(JSON.stringify(order));
	clone_order = { ...clone_order, ...integration_resp.acquirer_data };
	clone_order._id = new mongoose.Types.ObjectId(clone_order._id);
	const intgr_status = await integration_pipe.payout_check_status({
		order: clone_order,
		merchant_info: merchant_data,
	});
	const order_status = await getStatus({
		intgr_status,
		order: clone_order,
	});
	if (intgr_status.status == 'FAILED') {
		order_status.status = 'FAILED';
	}

	await payout_order_model.updateOne(
		{
			_id: order._id,
		},
		{
			process_status: 'PROCESSED',
			status: order_status.status,
			pay_id: intgr_status?.id || intgr_status?.orderId || '',
			message: order_status.message,
			supplier_message: intgr_status?.message || '',
		}
	);

	if (order_status.status == 'CAPTURED' || order_status.status == 'SUCCESS' || order_status.status == 'processed') {
		await payment_ledger.updateOne({ _id: pay_ledger._id }, { status: 'SUCCESS' });
	}
	if (['FAIL', 'FAILED', 'FAILURE'].includes(order_status.status)) {
		const ledger = {
			merchant: order.merchant.name,
			merchant_id: order.merchant.id,
			payment_type: 'CR',
			amount: Number(order.amount),
			transaction_id: order.trans_id,
			ballance: '',
			status: 'RELEASE',
			message: 'Amount released',
		};
		await new payment_ledger(ledger).save();
	}
	let status_order = await order_dbo.checkMessage(order_status);
	const status_resp = await ordstatus.payOutStatusCheck(order_status, status_order, intgr_status);
	if (merchant_data?.webhook_payout?.url) {
		const webhk_data = await new webhook_payout({
			orders: 1,
			status: 'INPROGRESS',
		}).save();

		delete status_resp.integration_response;
		let respdata = JSON.parse(JSON.stringify(status_resp));
		respdata.orderId = status_resp.reference_id;
		try {
			const webhook_resp = await axios.post(merchant_data.webhook_payout.url, respdata, { timeout: 10000 });
			const wd = {
				order_id: order.trans_id,
				data: respdata,
				prev_status: { status: order.status },
				webhook_resp: webhook_resp.data,
				webhook_id: webhk_data._id,
				status: true,
			};
			new webhook_payout_data(wd).save();
		} catch (e) {
			const wd = {
				order_id: order.trans_id,
				data: respdata,
				prev_status: { status: order.status },
				webhook_resp: e.message,
				webhook_id: webhk_data._id,
				status: false,
			};
			new webhook_payout_data(wd).save();
		}
		await webhook_payout.updateOne({ _id: webhk_data._id }, { status: 'FINISHED' });
	}

	return status_resp;
}
async function checkPayoutStatusService(req, reqId) {
	if (!req.body.identifier) {
		return {
			response: {
				status: false,
				message: 'identifier required',
			},
			data: {
				status: 'IDENTIFIER_REQUIRED',
				message: 'identifier required',
			},
			statusCode: 400,
			status: false,
			message: 'identifier required',
		};
	}

	let filter = {
		$or: [{ reference_id: req.body.identifier }, { trans_id: req.body.identifier }],
	};
	if (req.body.identifier) {
		filter = { trans_id: req.body.identifier };
	}
	const order = await payout_order_model.findOne(filter);

	if (!order) {
		return {
			response: {
				status: false,
				message: 'Transaction not found',
			},
			data: {
				status: 'ORDER_NOT_FOUND',
				message: 'Transaction not found',
			},
			statusCode: 404,
			status: false,
			message: 'Transaction not found',
		};
	}

	let clone_order = JSON.parse(JSON.stringify(order));
	clone_order._id = new mongoose.Types.ObjectId(clone_order._id);

	if ((req.body.verifySupplier === true || req.body.verifySupplier) && order.acquirer_id && order.acquirer_info) {
		let intgr_status = null;
		try {
			// Resolve acquirer info and use AcquirerFactory client if available
			const acquirers_info = await acquirers.findById(order.acquirer_id, { type: 1, services: 1, name: 1 });
			if (acquirers_info?.type) {
				const [acq, mode] = (acquirers_info.type || '').split('.') || [];
				const formattedMode = (mode || '').toUpperCase();
				if (acq && formattedMode) {
					const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
					if (client && typeof client.payoutTransactionStatus === 'function') {
						intgr_status = await client.payoutTransactionStatus(reqId, clone_order);
					}
				}
			}
		} catch (e) { }

		if (intgr_status.status == 'ERROR' || intgr_status.status == null) {
			intgr_status.status = 'PENDING';
		}
		const order_status = await getStatus({ intgr_status, order: clone_order });
		let status_order = await order_dbo.checkMessage(order_status);

		const currentStatus = (order.status || '').toString().toUpperCase();
		const nextStatus = (status_order?.abbreviation || order_status?.status || '').toString().toUpperCase();
		const failStatuses = ['FAIL', 'FAILED', 'FAILURE'];
		const successStatuses = ['SUCCESS', 'PROCESSED'];

		let finalStatus = nextStatus;
		let finalMessage = status_order?.message || order_status?.message;

		// Do not downgrade/flip terminal statuses stored in DB.
		if (failStatuses.includes(currentStatus) || successStatuses.includes(currentStatus)) {
			finalStatus = currentStatus;
			finalMessage = order.message || finalMessage;
		}

		order_status.status = finalStatus || order_status.status;
		order_status.message = finalMessage || order_status.message;
		// Update payout order status using transaction ID from status_order
		if (order_status?.trans_id && finalStatus && finalStatus !== currentStatus) {
			await payout_order_model.updateOne(
				{ trans_id: order_status.trans_id },
				{
					$set: {
						status: finalStatus,
						message: finalMessage,
						supplier_message: intgr_status?.message || '',
					},
				}
			);
		}
		let status_resp = await ordstatus.payOutStatusCheck(order_status, status_order);
		status_resp.integration_response = intgr_status;
		return status_resp;
	}

	// When verifySupplier is false, return response without integration_response
	let clone_order_simple = JSON.parse(JSON.stringify(order));
	clone_order_simple._id = new mongoose.Types.ObjectId(clone_order_simple._id);
	const order_status = await getStatus({ intgr_status: {}, order: clone_order_simple });
	let status_order = await order_dbo.checkMessage(order_status);
	let status_resp = await ordstatus.payOutStatusCheck(order_status, status_order);
	return status_resp;
}

async function checkMerchantBalanceService(req) {
	try {
		if (req.headers.mid) {
			const merch_id = await merchant.findOne({ mid: req.headers.mid }, { _id: 1 });
			if (merch_id?._id) {
				const balance_data = await payment_ledger
					.findOne({ merchant_id: merch_id._id }, { balance: 1 })
					.sort({ createdAt: -1, _id: -1 });
				if (balance_data?.balance) {
					return {
						available_balance: balance_data.balance,
						currency: 'INR',
						status: true,
					};
				} else {
					return {
						status: false,
						available_balance: 0,
					};
				}
			} else {
				return {
					status: false,
					message: 'MID not found',
				};
			}
		} else {
			return {
				status: false,
				message: 'Invalid mid',
			};
		}
	} catch (Err) {
		return {
			status: false,
			message: Err.message,
		};
	}
}

async function checkLastTransactionsService(req) {
	//NOSONAR
	const merchant = require('../../../src/database/models/merchant');
	const mongoose = require('mongoose');

	if (!req.headers.mid) {
		return { status: false, message: 'Invalid Credentials' };
	}

	const merch_id = await merchant.findOne({ mid: req.headers.mid }, '_id');
	if (!merch_id?.__id) {
		return { status: false, message: 'Invalid Credentials' };
	}

	const txn_data = await payout_order_model
		.find({ 'merchant.id': new mongoose.Types.ObjectId(merch_id._id) }, req.body.fields)
		.sort({ _id: -1 })
		.skip(req.body.offset ? req.body.offset : 0)
		.limit(req.body.limit ? req.body.limit : 0);

	if (txn_data.length > 0) {
		for (let txn of txn_data) {
			if (txn.transfer_type?.account_number)
				txn.transfer_type.account_number = await maskAccountNumber(txn.transfer_type.account_number.toString(), '*', 4);
			if (txn.transfer_type?.beneficiary_name)
				txn.transfer_type.beneficiary_name = await maskName(txn.transfer_type.beneficiary_name.toString());
			if (txn.transfer_type?.ifsc_code)
				txn.transfer_type.ifsc_code = await maskAccountNumber(txn.transfer_type.ifsc_code.toString(), 'x', 2);
		}
		return txn_data;
	} else {
		return { status: true, message: 'no records found' };
	}
}

async function createContactService(req) {
	try {
		const contactDetails = {
			name: req.body.name,
			email: req.body.email,
			contact: req.body.phone,
			type: req.body.type,
			reference_id: req.body.order_id,
			notes: {
				random_key_1: req.body.note1,
				random_key_2: req.body.note2,
			},
		};

		const response = await axios.post('https://api.razorpay.com/v1/contacts', contactDetails, {
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return response.data;
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to create contact',
		};
	}
}

async function fetchContactsService() {
	try {
		const response = await axios.get('https://api.razorpay.com/v1/contacts', {
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return response.data;
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to fetch contacts',
		};
	}
}

async function fetchContactByIDService(req) {
	try {
		const response = await axios.get(`https://api.razorpay.com/v1/contacts/${req.params.id}`, {
			headers: {
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return response.data;
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to fetch contact',
		};
	}
}

async function createFundCardAccountService(req) {
	try {
		const fundCardAccount = {
			contact_id: req.body.contact_id,
			account_type: 'card',
			card: {
				name: req.body.card.name,
				number: req.body.card.number,
			},
		};
		const response = await axios.post('https://api.razorpay.com/v1/fund_accounts', fundCardAccount, {
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to create fund card account',
		};
	}
}

async function createFundVPAaccountService(req) {
	try {
		const fundVPAaccount = {
			contact_id: req.body.contact_id,
			account_type: 'vpa',
			vpa: {
				address: req.body.vpa.address,
			},
		};
		const response = await axios.post('https://api.razorpay.com/v1/fund_accounts', fundVPAaccount, {
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to create fund VPA account',
		};
	}
}

async function fetchAllFundAccountsService() {
	try {
		const response = await axios.get('https://api.razorpay.com/v1/fund_accounts', {
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return response.data;
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to fetch fund accounts',
		};
	}
}

async function fetchFundAccByIDService(req) {
	try {
		const response = await axios.get(`https://api.razorpay.com/v1/fund_accounts/${req.params.id}`, {
			headers: {
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return response.data;
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to fetch fund account by ID',
		};
	}
}

async function createPayoutVPAaccountService(req) {
	try {
		const payoutVPAaccount = {
			account_number: req.body.account_number || '7878780080316316',
			fund_account_id: req.body.fund_account_id || 'fa_00000000000001',
			amount: req.body.amount || 1000000,
			currency: req.body.currency || 'INR',
			mode: req.body.mode || 'UPI',
			purpose: req.body.purpose || 'refund',
			queue_if_low_balance: req.body.queue_if_low_balance !== undefined ? req.body.queue_if_low_balance : true,
			reference_id: req.body.reference_id || 'Acme Transaction ID 12345',
			narration: req.body.narration || 'Acme Corp Fund Transfer',
			notes: req.body.notes || {
				notes_key_1: 'Tea, Earl Grey, Hot',
				notes_key_2: 'Tea, Earl Grey… decaf.',
			},
		};
		const response = await axios.post(config.razorpayX.create_payout_account, payoutVPAaccount, {
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to create payout VPA account',
		};
	}
}

async function fetchAllPayoutsService(req) {
	try {
		// Replace {account_number} with actual value from req if needed
		const account_number = req.query.account_number || '{account_number}';
		const url = `https://api.razorpay.com/v1/payouts?account_number=${account_number}`;
		const response = await axios.get(url, {
			headers: {
				'Content-Type': 'application/json',
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return response.data;
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to fetch payouts',
		};
	}
}

async function fetchPayoutByIDService(req) {
	try {
		const payoutId = req.params.id || '{pout_id}';
		const url = `https://api.razorpay.com/v1/payouts/${payoutId}`;
		const response = await axios.get(url, {
			headers: {
				Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
			},
			timeout: 10000,
		});
		return response.data;
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to fetch payout by ID',
		};
	}
}

async function cancelQueuedPayoutsService(req) {
	try {
		const payoutId = req.params.id || '{pout_id}';
		const url = `https://api.razorpay.com/v1/payouts/${payoutId}/cancel`;
		const response = await axios.post(
			url,
			{}, // No body required for this endpoint
			{
				headers: {
					'Content-Type': 'application/json',
					Authorization: 'Basic cnpwX3Rlc3RfZldDNHdhT0ZNelNaOTk6a0VwN21RTjN5cHVHY3p3ZjRoWEJKaXk2', //NOSONAR
				},
				timeout: 10000,
			}
		);
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to cancel payout',
		};
	}
}

async function dashhPeAuthorizeService(req) {
	try {
		const dashhReq = {
			payId: req.body.payId,
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/authorize', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to authorize',
		};
	}
}

async function dashhpeVerifyTokenService(req) {
	try {
		const dashhReq = {
			payId: req.body.payId,
			authorization: 'token to be verified',
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/verifyToken', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to verify token',
		};
	}
}

async function accountGetBalanceService(req) {
	try {
		const dashhReq = {
			payId: req.body.payId,
			authorization: 'auth token needs to be passed',
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/account/getBalance', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to get account balance',
		};
	}
}

async function addBeneficiaryService(req) {
	try {
		const dashhReq = {
			authorization: req.body.authorization, // mandatory
			payId: req.body.payId, // mandatory
			beneId: req.body.beneId, // mandatory
			name: req.body.name, // mandatory
			email: req.body.email, // mandatory
			phone: req.body.phone, // mandatory
			bankAccount: req.body.bankAccount, // optional
			ifsc: req.body.ifsc, // optional
			address1: req.body.address1, // mandatory
			city: req.body.city, // optional
			state: req.body.state, // optional
			pincode: req.body.pincode, // optional
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/beneficiary/addBeneficiary', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to add beneficiary',
		};
	}
}

async function getBeneficiaryService(req) {
	try {
		const dashhReq = {
			authorization: req.body.authorization, // auth token
			payId: req.body.payId, // provided by DasshPe
			beneId: req.body.beneId, // Beneficiary Id
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/beneficiary/getBeneficiary', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to get beneficiary',
		};
	}
}

async function getBeneficiaryIDService(req) {
	try {
		const dashhReq = {
			authorization: req.body.authorization, // auth token
			payId: req.body.payId, // provided by dashh pe
			bankAccount: req.body.bankAccount, // benef bank acc number
			ifsc: req.body.ifsc, // benef bank ifsc
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/beneficiary/getBeneId', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to get beneficiary ID',
		};
	}
}

async function removeBeneficiaryService(req) {
	try {
		const dashhReq = {
			authorization: req.body.authorization, // auth token
			payId: req.body.payId, // provided by dashh pe
			beneId: req.body.beneId, // Beneficiaries Id to delete
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/beneficiary/removeBeneficiary', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to remove beneficiary',
		};
	}
}

async function requestAsyncTransferService(req) {
	try {
		const dashhReq = {
			authorization: req.body.authorization,
			payId: req.body.payId,
			beneId: req.body.beneId,
			amount: req.body.amount,
			transferId: req.body.transferId,
			transferMode: req.body.transferMode, // optional
			remarks: req.body.remarks, // optional
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/transfer/requestAsyncTransfer', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to request async transfer',
		};
	}
}

async function getTransferStatusService(req) {
	try {
		const dashhReq = {
			authorization: req.body.authorization,
			payId: req.body.payId,
			referenceId: req.body.referenceId,
			transferId: req.body.transferId,
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/transfer/getTransferStatus', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to get transfer status',
		};
	}
}

async function upiDetailsService(req) {
	try {
		const dashhReq = {
			authorization: req.body.authorization,
			payId: req.body.payId,
			name: req.body.name,
			vpa: req.body.vpa,
		};
		const response = await axios.post(config.dashhPay.test_env_url + '/validation/upiDetails', dashhReq, {
			headers: {
				'Content-Type': 'application/json',
			},
			timeout: 10000,
		});
		return {
			status: true,
			data: response.data,
		};
	} catch (error) {
		return {
			status: false,
			message: error.response?.data?.message || 'Failed to validate UPI details',
		};
	}
}

async function payoutProcessStatusService(req) {
	if (!req.params.id) {
		return {
			status: false,
			message: 'id required',
		};
	}

	let filter = {
		$or: [{ reference_id: req.params.id }, { trans_id: req.params.id }],
	};
	if (mongoose.Types.ObjectId.isValid(req.params.id)) {
		filter = { _id: new mongoose.Types.ObjectId(req.params.id) };
	}
	const order = await payout_order_model.findOne(filter);

	if (!order) {
		return {
			status: false,
			message: 'Order not found',
		};
	}

	if (order.process_status === 'UNPROCESSED') {
		return { message: 'Order  will process soon' };
	}

	if (order.process_status === 'PROCESSED') {
		return { message: 'Order is already processed' };
	}

	if (order.process_status === 'INPROCESS' && order.acquirer_info) {
		await payout_order_model.updateOne({ _id: order._id }, { process_status: 'PROCESSED' });
		return { message: 'Order reverted to processed' };
	}
	if (order.process_status === 'INPROCESS') {
		await payout_order_model.updateOne({ _id: order._id }, { process_status: 'UNPROCESSED' });
		return { message: 'Order reverted to unprocessed' };
	}
}

// Helper function (move from controller if not already in service)
async function getStatus(obj) {
	const { intgr_status, order } = obj;
	if (intgr_status) {
		order.pay_id = intgr_status.pay_id ? intgr_status.pay_id : '';
		const acquirer_statuses = await acquirers.findOne(
			{
				_id: order.acquirer_id,
			},
			{
				status_mapping: 1,
			}
		);
		if (acquirer_statuses?.status_mapping) {
			let dbstatus = acquirer_statuses.status_mapping.filter((dt) => dt.aqcode == intgr_status.status);
			if (dbstatus.length > 0) {
				const dbstatus_codes = await status_codes.findOne({
					code: dbstatus[0].code,
					category: 'payout',
				});
				if (dbstatus_codes) {
					order.status = dbstatus_codes.abbreviation;
					order.message = dbstatus_codes.message;
					order.supplier_message = intgr_status.message;
				}
			}
		}
	}
	return order;
}

async function maskAccountNumber(str, mask, n = 4) {
	return ('' + str).slice(0, -n).replace(/./g, mask) + ('' + str).slice(-n);
}

async function maskName(name) {
	let regex = /\b(\w)\w+(\w)\b/g;
	return name.replace(regex, '$1**$2');
}

async function createFundBenAaccountService(req) {
	try {
		let payload = {};
		const reqId = req.requestId || req.requestId || req.body?.reqId || null;
		const orderContext = { merchant: { mid: req.headers?.mid || req.body?.mid || '' } };
		await extraLogger(reqId, orderContext, { reqBody: req.body }, 'CREATE_BENEFICIARY_REQ');

		// Support minimal creation: if caller provides an external beneficiaryRefId
		// along with either account number (BANK) or vpa (UPI), persist a local record
		// without calling the external BeneAddition endpoint.
		if (req.body.beneficiaryRefId && (req.body.beneficiary_account_no || req.body.vpa || req.body.identifier)) {
			try {
				const isUpi = Boolean(req.body.vpa) || (req.body.type && req.body.type.toString().toUpperCase() === 'UPI');
				let record;
				// Check duplicate first
				if (isUpi) {
					const existing = await beneficiaryModel
						.findOne({ vpa: req.body.vpa, reference_id: req.body.merchant_order_token })
						.lean();
					if (existing) {
						await extraLogger(
							reqId,
							orderContext,
							{
								beneficiaryRefId: existing.beneficiaryRefId,
								vpa: req.body.vpa,
								merchant_order_token: req.body.merchant_order_token,
							},
							'CREATE_BENEFICIARY_DUPLICATE'
						);
						return {
							status: true,
							registered: true,
							message: 'Beneficiary already registered',
							beneficiaryRefId: existing.beneficiaryRefId,
							merchant_order_token: existing.reference_id,
						};
					}
				} else {
					const existing = await beneficiaryModel
						.findOne({
							beneficiary_account_no: req.body.beneficiary_account_no,
							ifsc: req.body.ifsc,
							reference_id: req.body.merchant_order_token,
						})
						.lean();
					if (existing) {
						await extraLogger(
							reqId,
							orderContext,
							{
								beneficiaryRefId: existing.beneficiaryRefId,
								beneficiary_account_no: req.body.beneficiary_account_no,
								ifsc: req.body.ifsc,
								merchant_order_token: req.body.merchant_order_token,
							},
							'CREATE_BENEFICIARY_DUPLICATE'
						);
						return {
							status: true,
							registered: true,
							message: 'Beneficiary already registered',
							beneficiaryRefId: existing.beneficiaryRefId,
							merchant_order_token: existing.reference_id,
						};
					}
				}
				if (isUpi) {
					record = {
						type: 'UPI',
						identifier: req.body.identifier || '',
						beneficiary_name: req.body.beneficiary_name || '',
						vpa: req.body.vpa || '',
						beneficiaryRefId: req.body.beneficiaryRefId,
						reference_id: req.body.merchant_order_token || '',
						raw_response: { imported: true },
					};
				} else {
					record = {
						type: 'BANK',
						identifier: req.body.identifier || '',
						beneficiary_name: req.body.beneficiary_name || '',
						beneficiary_account_no: req.body.beneficiary_account_no || '',
						ifsc: req.body.ifsc || '',
						beneficiaryType: req.body.beneficiaryType || '',
						beneficiaryRefId: req.body.beneficiaryRefId,
						reference_id: req.body.merchant_order_token || '',
						raw_response: { imported: true },
					};
				}
				const saved = await new beneficiaryModel(record).save();
				// Log DB save for minimal import path
				await extraLogger(
					reqId,
					orderContext,
					{
						record,
						savedId: saved._id,
						beneficiaryRefId: saved.beneficiaryRefId,
						merchant_order_token: saved.reference_id,
					},
					'CREATE_BENEFICIARY_DB_SAVE_MINIMAL'
				);
				await extraLogger(
					reqId,
					{
						merchant: { mid: req.headers?.mid || '' },
						beneficiaryRefId: saved.beneficiaryRefId,
						merchant_order_token: saved.reference_id,
					},
					{ response: { imported: true } },
					'CREATE_BENEFICIARY_SUCCESS'
				);
				return {
					status: true,
					beneficiaryRefId: saved.beneficiaryRefId,
					merchant_order_token: saved.reference_id,
					message: 'Beneficiary saved',
				};
			} catch (dbErr) {
				return { status: false, message: 'Failed to save beneficiary', error: dbErr.message || String(dbErr) };
			}
		}
		const reqType = (req.body.type || '').toString().toUpperCase();

		if (reqType === 'UPI') {
			if (!req.body.vpa || typeof req.body.vpa !== 'string' || !req.body.vpa.trim()) {
				return { status: false, message: 'vpa is required for UPI' };
			}
			payload = { vpa: { address: req.body.vpa.trim() } };
		} else if (reqType === 'BANK') {
			const fieldMap = {
				beneficiary_name: 'BnfName',
				beneficiary_nick_name: 'BnfNickName',
				beneficiary_account_no: 'BnfAccNo',
				ifsc: 'IFSC',
				beneficiaryType: 'PayeeType',
			};

			const providedKeys = Object.keys(fieldMap).filter((k) => req.body[k] !== undefined && req.body[k] !== null);
			if (providedKeys.length === 0) {
				return { status: false, message: 'No beneficiary fields provided' };
			}

			const emptyKeys = providedKeys.filter((k) => {
				const v = req.body[k];
				return typeof v === 'string' ? !v.trim() : v === undefined || v === null;
			});
			if (emptyKeys.length) {
				return { status: false, message: 'Missing mandatory beneficiary fields: ' + emptyKeys.join(', ') };
			}

			let payeeTypeValue = null;
			if (providedKeys.includes('beneficiaryType')) {
				payeeTypeValue = req.body.beneficiaryType.toString().toUpperCase();
				if (!['O', 'W'].includes(payeeTypeValue)) {
					return {
						status: false,
						message: "Invalid beneficiaryType. Allowed values: 'O' (other banks) or 'W' (within bank)",
					};
				}
			}

			payload = {
				CrpId: 'SESPRODUCT',
				CrpUsr: '389018',
				AGGR_ID: req.body.AGGR_ID || 'XXX',
				URN: req.body.URN || 'XXX',
			};
			providedKeys.forEach((k) => {
				const apiKey = fieldMap[k];
				const val = typeof req.body[k] === 'string' ? req.body[k].toString().trim() : req.body[k];
				payload[apiKey] = k === 'beneficiaryType' ? payeeTypeValue : val;
			});
		} else {
			return { status: false, message: "Invalid type. Allowed types: 'UPI' or 'BANK'." };
		}

		await extraLogger(reqId, orderContext, { payload }, 'CREATE_BENEFICIARY_PAYLOAD');

		let response;
		try {
			//console.log('Calling beneficiary addition API with payload:', payload);
			// Uncomment and use the real endpoint in production
			// response = await axios.post(
			// 	'https://apibankingonesandbox.icicibank.com/api/Corporate/CIB/v1/BeneAddition',
			// 	payload,
			// 	{ headers: { 'Content-Type': 'application/json' }, timeout: 10000 }
			// );
			// Sandbox fallback for local testing:
			response = {
				data: {
					BNF_ID: '4836',
					Message:
						'You may not be able to make Fund transfer immediately with newly added payee, please check payee status before proceeding',
					Response: 'SUCCESS',
				},
			};
		} catch (apiErr) {
			await extraLogger(
				reqId,
				orderContext,
				{ error: apiErr.message || apiErr },
				'CREATE_BENEFICIARY_API_ERR',
				'ERROR'
			);
			return { status: false, message: 'Beneficiary creation API request failed', error: apiErr.message || apiErr };
		}

		const respData = response.data || {};
		await extraLogger(reqId, orderContext, { response: respData }, 'CREATE_BENEFICIARY_API_RES');
		const bnfId = respData.BNF_ID || respData.bnf_id || respData.id || null;
		const message = respData.Message || respData.message || 'Beneficiary added successfully';
		const status = (respData.Response || respData.response || '').toString().toUpperCase() || 'SUCCESS';

		if (status !== 'SUCCESS' || !bnfId) {
			await extraLogger(reqId, orderContext, { response: respData }, 'CREATE_BENEFICIARY_API_NON_SUCCESS', 'ERROR');
			return { status: false, message: 'Beneficiary creation failed', response: respData };
		}

		let savedDoc = null;
		try {
			if (reqType === 'BANK') {
				// Prevent duplicate bank account + IFSC entries
				const existing = await beneficiaryModel
					.findOne({
						beneficiary_account_no: req.body.beneficiary_account_no,
						ifsc: req.body.ifsc,
						reference_id: req.body.merchant_order_token,
					})
					.lean();
				if (existing) {
					await extraLogger(
						reqId,
						{ merchant: { mid: req.headers?.mid || '' } },
						{
							beneficiaryRefId: existing.beneficiaryRefId,
							beneficiary_account_no: req.body.beneficiary_account_no,
							ifsc: req.body.ifsc,
							merchant_order_token: req.body.merchant_order_token,
						},
						'CREATE_BENEFICIARY_DUPLICATE'
					);
					return {
						status: true,
						registered: true,
						message: 'Beneficiary already registered',
						beneficiaryRefId: existing.beneficiaryRefId,
						merchant_order_token: existing.reference_id,
					};
				}
				const record = {
					type: req.body.type,
					identifier: req.body.identifier,
					beneficiary_name: req.body.beneficiary_name || '',
					beneficiary_nick_name: req.body.beneficiary_nick_name || '',
					beneficiary_account_no: req.body.beneficiary_account_no || '',
					ifsc: req.body.ifsc || '',
					beneficiaryType: req.body.beneficiaryType || '',
					bnfId,
					reference_id: req.body.merchant_order_token || '',
					raw_response: respData,
				};
				savedDoc = await new beneficiaryModel(record).save();
				await extraLogger(
					reqId,
					{ merchant: { mid: req.headers?.mid || '' }, beneficiaryRefId: savedDoc.beneficiaryRefId },
					{ record, savedId: savedDoc._id },
					'CREATE_BENEFICIARY_DB_SAVE'
				);
			} else {
				// Prevent duplicate UPI entries
				const existing = await beneficiaryModel.findOne({ vpa: req.body.vpa }).lean();
				if (existing) {
					await extraLogger(
						reqId,
						{ merchant: { mid: req.headers?.mid || '' } },
						{
							beneficiaryRefId: existing.beneficiaryRefId,
							vpa: req.body.vpa,
							merchant_order_token: req.body.merchant_order_token,
						},
						'CREATE_BENEFICIARY_DUPLICATE'
					);
					return {
						status: true,
						registered: true,
						message: 'Beneficiary already registered',
						beneficiaryRefId: existing.beneficiaryRefId,
						merchant_order_token: existing.reference_id,
					};
				}
				const record = {
					type: req.body.type,
					identifier: req.body.identifier,
					beneficiary_name: req.body.beneficiary_name || '',
					vpa: req.body.vpa || '',
					bnfId,
					reference_id: req.body.merchant_order_token || '',
					raw_response: respData,
				};
				savedDoc = await new beneficiaryModel(record).save();
				await extraLogger(
					reqId,
					{ merchant: { mid: req.headers?.mid || '' }, beneficiaryRefId: savedDoc.beneficiaryRefId },
					{ record, savedId: savedDoc._id },
					'CREATE_BENEFICIARY_DB_SAVE'
				);
			}
		} catch (dbErr) {
			await extraLogger(reqId, orderContext, { error: dbErr.message || dbErr }, 'CREATE_BENEFICIARY_DB_ERR', 'ERROR');
			return {
				status: true,
				warning: 'DB_SAVE_FAILED',
				message,
				dbError: dbErr.message || String(dbErr),
			};
		}

		await extraLogger(
			reqId,
			{ merchant: { mid: req.headers?.mid || '' }, beneficiaryRefId: savedDoc.beneficiaryRefId },
			{ response: respData },
			'CREATE_BENEFICIARY_SUCCESS'
		);
		return {
			status: true,
			beneficiaryRefId: savedDoc._id ? savedDoc.beneficiaryRefId.toString() : null,
			merchant_order_token: savedDoc.reference_id || null,
			message,
		};
	} catch (error) {
		await extraLogger(
			null,
			{ merchant: { mid: req.headers?.mid || '' } },
			{ error: error?.response?.data || error.message || error },
			'CREATE_BENEFICIARY_FATAL_ERR',
			'ERROR'
		);
		return {
			status: false,
			message: error?.response?.data?.message || error.message || 'Failed to create beneficiary account',
		};
	}
}

async function createCIBRegistrationService(req) {
	try {
		// Expect validated body (validateCibRegistration middleware should run before)
		const body = req.body || {};
		const reqId = req.requestId || req.body?.reqId || null;
		const orderContext = { merchant: { mid: req.headers?.mid || req.body?.mid || '' } };
		await extraLogger(reqId, orderContext, { payload: body }, 'CREATE_CIB_REGISTRATION_REQ');
		const payload = {
			CORPID: body.CORPID,
			USERID: body.USERID,
			AGGRNAME: body.AGGRNAME,
			AGGRID: body.AGGRID,
			URN: body.URN,
			ALIASID: Object.prototype.hasOwnProperty.call(body, 'ALIASID') ? body.ALIASID : null,
		};

		const uatUrl = 'https://apibankingonesandbox.icicibank.com/api/Corporate/CIB/v1/Registration';
		const env = (config.environment || '').toString().toUpperCase();
		const url = uatUrl;

		let response;
		try {
			await extraLogger(reqId, orderContext, { url, payload }, 'CREATE_CIB_REGISTRATION_API_REQ');
			response = await axios.post(url, payload, { headers: { 'Content-Type': 'application/json' }, timeout: 15000 });
			await extraLogger(
				reqId,
				orderContext,
				{ response: response?.data ?? response },
				'CREATE_CIB_REGISTRATION_API_RES'
			);
		} catch (apiErr) {
			await extraLogger(
				reqId,
				orderContext,
				{ error: apiErr?.response?.data || apiErr?.response || apiErr?.message || apiErr },
				'CREATE_CIB_REGISTRATION_API_ERR',
				'ERROR'
			);
			return { status: false, message: 'CIB registration request failed', error: apiErr.message || String(apiErr) };
		}

		const resp = response?.data ?? {};
		// Normalize output keys expected by caller
		const out = {
			AGGRNAME: resp.AGGRNAME || payload.AGGRNAME,
			AGGRID: resp.AGGRID || payload.AGGRID,
			CORPID: resp.CORPID || payload.CORPID,
			USERID: resp.USERID || payload.USERID,
			URN: resp.URN || payload.URN,
			Response: resp.Response || resp.response || (resp.Status ? resp.Status : 'SUCCESS'),
			Message: resp.Message || resp.message || '',
		};

		return { status: true, data: out };
	} catch (err) {
		await extraLogger(
			null,
			{ merchant: { mid: req.headers?.mid || '' } },
			{ error: err?.message || err },
			'CREATE_CIB_REGISTRATION_FATAL_ERR',
			'ERROR'
		);
		return { status: false, message: err.message || 'Failed to register CIB' };
	}
}

async function checkBeneficiaryStatusService(req) {
	try {
		const type = (req.body.type || '').toString().toUpperCase();
		const reqId = req.requestId || req.body?.reqId || null;
		const orderContext = { merchant: { mid: req.headers?.mid || req.body?.mid || '' } };
		await extraLogger(reqId, orderContext, { reqBody: req.body }, 'CHECK_BENEFICIARY_STATUS_REQ');
		// If beneficiaryRefId provided (external or previously issued id), find by beneficiaryRefId
		if (req.body.beneficiaryRefId) {
			const filter = { $or: [{ beneficiaryRefId: req.body.beneficiaryRefId }] };
			const doc = await beneficiaryModel.findOne(filter).lean();
			if (doc) {
				const created = doc.createdAt || doc._id?.getTimestamp?.();
				const createdAt = created ? new Date(created) : null;
				const createdAtFormatted = formatDateTime(createdAt);
				const minutesSince = createdAt ? Math.floor((Date.now() - createdAt.getTime()) / 60000) : null;
				const waitMinutes = 30;
				const minutesLeft = minutesSince != null ? Math.max(0, waitMinutes - minutesSince) : null;
				const docType = (doc.type || '').toString().toUpperCase();
				const beneficiary =
					docType === 'UPI'
						? {
							beneficiary_name: doc.beneficiary_name || '',
							vpa: doc.vpa || '',
							merchant_order_token: doc.reference_id || '',
						}
						: {
							beneficiary_name: doc.beneficiary_name || '',
							ifsc: doc.ifsc || '',
							beneficiary_account_no: doc.beneficiary_account_no || '',
							merchant_order_token: doc.reference_id || '',
						};
				await extraLogger(
					reqId,
					orderContext,
					{ beneficiary, createdAt: createdAtFormatted, minutesLeft },
					'CHECK_BENEFICIARY_STATUS_FOUND'
				);
				return {
					status: true,
					registered: true,
					message: 'Beneficiary registered',
					beneficiary,
					createdAt: createdAtFormatted,
					minutesLeftToTransfer: minutesLeft,
				};
			}
			await extraLogger(
				reqId,
				orderContext,
				{ beneficiaryRefId: req.body.beneficiaryRefId },
				'CHECK_BENEFICIARY_STATUS_NOT_FOUND'
			);
			return { status: true, registered: false, message: 'Beneficiary not found' };
		}

		// If beneficiaryRefId provided, find by _id or beneficiaryRefId (duplicate block preserved)
		if (req.body.beneficiaryRefId) {
			const filter = { $or: [{ beneficiaryRefId: req.body.beneficiaryRefId }] };
			const doc = await beneficiaryModel.findOne(filter).lean();
			if (doc) {
				const created = doc.createdAt || doc._id?.getTimestamp?.();
				const createdAt = created ? new Date(created) : null;
				const createdAtFormatted = formatDateTime(createdAt);
				const minutesSince = createdAt ? Math.floor((Date.now() - createdAt.getTime()) / 60000) : null;
				const waitMinutes = 30;
				const minutesLeft = minutesSince != null ? Math.max(0, waitMinutes - minutesSince) : null;
				const docType = (doc.type || '').toString().toUpperCase();
				const beneficiary =
					docType === 'UPI'
						? {
							beneficiary_name: doc.beneficiary_name || '',
							vpa: doc.vpa || '',
							merchant_order_token: doc.reference_id || '',
						}
						: {
							beneficiary_name: doc.beneficiary_name || '',
							ifsc: doc.ifsc || '',
							beneficiary_account_no: doc.beneficiary_account_no || '',
							merchant_order_token: doc.reference_id || '',
						};
				await extraLogger(
					reqId,
					orderContext,
					{ beneficiary, createdAt: createdAtFormatted, minutesLeft },
					'CHECK_BENEFICIARY_STATUS_FOUND'
				);
				return {
					status: true,
					registered: true,
					message: 'Beneficiary registered',
					beneficiary,
					createdAt: createdAtFormatted,
					minutesLeftToTransfer: minutesLeft,
				};
			}
			await extraLogger(
				reqId,
				orderContext,
				{ beneficiaryRefId: req.body.beneficiaryRefId },
				'CHECK_BENEFICIARY_STATUS_NOT_FOUND'
			);
			return { status: true, registered: false, message: 'Beneficiary not found' };
		}

		if (type === 'BANK') {
			if (!req.body.beneficiary_account_no || !req.body.ifsc) {
				await extraLogger(
					reqId,
					orderContext,
					{ missing: ['beneficiary_account_no', 'ifsc'] },
					'CHECK_BENEFICIARY_STATUS_INVALID_REQUEST',
					'ERROR'
				);
				return { status: false, message: 'beneficiary_account_no and ifsc required for BANK' };
			}
			const doc = await beneficiaryModel
				.findOne({ beneficiary_account_no: req.body.beneficiary_account_no, ifsc: req.body.ifsc })
				.lean();
			if (doc) {
				const created = doc.createdAt || doc._id?.getTimestamp?.();
				const createdAt = created ? new Date(created) : null;
				const createdAtFormatted = formatDateTime(createdAt);
				const minutesSince = createdAt ? Math.floor((Date.now() - createdAt.getTime()) / 60000) : null;
				const waitMinutes = 30;
				const minutesLeft = minutesSince != null ? Math.max(0, waitMinutes - minutesSince) : null;
				const beneficiary = {
					beneficiary_name: doc.beneficiary_name || '',
					ifsc: doc.ifsc || '',
					beneficiary_account_no: doc.beneficiary_account_no || '',
					merchant_order_token: doc.reference_id || '',
				};
				await extraLogger(
					reqId,
					orderContext,
					{ beneficiary, createdAt: createdAtFormatted, minutesLeft },
					'CHECK_BENEFICIARY_STATUS_FOUND'
				);
				return {
					status: true,
					registered: true,
					message: 'Beneficiary registered',
					beneficiary,
					createdAt: createdAtFormatted,
					minutesLeftToTransfer: minutesLeft,
				};
			}
			await extraLogger(
				reqId,
				orderContext,
				{ beneficiary_account_no: req.body.beneficiary_account_no, ifsc: req.body.ifsc },
				'CHECK_BENEFICIARY_STATUS_NOT_FOUND'
			);
			return { status: true, registered: false, message: 'Beneficiary not found' };
		} else if (type === 'UPI') {
			if (!req.body.vpa) {
				await extraLogger(
					reqId,
					orderContext,
					{ missing: ['vpa'] },
					'CHECK_BENEFICIARY_STATUS_INVALID_REQUEST',
					'ERROR'
				);
				return { status: false, message: 'vpa required for UPI' };
			}
			const doc = await beneficiaryModel.findOne({ vpa: req.body.vpa }).lean();
			if (doc) {
				const created = doc.createdAt || doc._id?.getTimestamp?.();
				const createdAt = created ? new Date(created) : null;
				const minutesSince = createdAt ? Math.floor((Date.now() - createdAt.getTime()) / 60000) : null;
				const waitMinutes = 30;
				const minutesLeft = minutesSince != null ? Math.max(0, waitMinutes - minutesSince) : null;
				const beneficiary = {
					beneficiary_name: doc.beneficiary_name || '',
					vpa: doc.vpa || '',
					merchant_order_token: doc.reference_id || '',
				};
				await extraLogger(
					reqId,
					orderContext,
					{ beneficiary, createdAt, minutesLeft },
					'CHECK_BENEFICIARY_STATUS_FOUND'
				);
				return {
					status: true,
					registered: true,
					message: 'Beneficiary registered',
					beneficiary,
					createdAt,
					minutesLeftToTransfer: minutesLeft,
				};
			}
			await extraLogger(reqId, orderContext, { vpa: req.body.vpa }, 'CHECK_BENEFICIARY_STATUS_NOT_FOUND');
			return { status: true, registered: false, message: 'Beneficiary not found' };
		}

		await extraLogger(reqId, orderContext, { type }, 'CHECK_BENEFICIARY_STATUS_INVALID_TYPE', 'ERROR');
		return { status: false, message: "Invalid or missing 'type' (UPI or BANK)" };
	} catch (err) {
		try {
			const reqId = req?.requestId || (req?.body && req.body.reqId) || null;
			const orderContext = { merchant: { mid: req.headers?.mid || req.body?.mid || '' } };
			await extraLogger(
				reqId,
				orderContext,
				{ error: err.message || String(err) },
				'CHECK_BENEFICIARY_STATUS_ERR',
				'ERROR'
			);
		} catch (logErr) { }

		return { status: false, message: err.message || 'Failed to check beneficiary status' };
	}
}

async function encryptionPayoutDataService(req) {
	try {
		// Use hybrid encryption: RSA-encrypt a random AES key, AES-GCM encrypt the payload
		const reqId = req.requestId || req.body?.reqId || null;
		const orderContext = { merchant: { mid: req.headers?.mid || req.body?.mid || '' } };
		const payload = req.body || req;
		await extraLogger(reqId, orderContext, { payload }, 'ENCRYPT_PAYOUT_DATA_REQ');
		const merchantDoc = req.headers?.mid
			? await merchant.findOne({ mid: req.headers.mid }, { payout_rsa_public_key: 1 }).lean()
			: null;
		const publicKeyValue = merchantDoc?.payout_rsa_public_key;
		if (!publicKeyValue) {
			return { status: false, message: 'Merchant RSA public key not configured' };
		}
		const result = rsaEncryptMiddleware(publicKeyValue, payload);
		// result: { encryptedKey, encryptedData }
		await extraLogger(reqId, orderContext, { result }, 'ENCRYPT_PAYOUT_DATA_RES');
		return { status: true, data: result };
	} catch (error) {
		await extraLogger(
			null,
			{ merchant: { mid: req.headers?.mid || '' } },
			{ error: error.response?.data || error.message || error },
			'ENCRYPT_PAYOUT_DATA_ERR',
			'ERROR'
		);
		return {
			status: false,
			message: error.response?.data?.message || error.message || 'Failed to encrypt payout data',
		};
	}
}

async function decryptionPayoutDataService(req) {
	try {
		const { encryptedKey, encryptedData, encrypted } = req.body;
		if ((!encryptedKey || !encryptedData) && !encrypted) {
			return { status: false, message: 'encryptedKey and encryptedData OR encrypted are required' };
		}
		const reqId = req.requestId || req.body?.reqId || null;
		const orderContext = { merchant: { mid: req.headers?.mid || req.body?.mid || '' } };
		await extraLogger(reqId, orderContext, { encryptedKey, encryptedData, encrypted }, 'DECRYPT_PAYOUT_DATA_REQ');
		const privateKey = req.headers?.mid
			? await merchant.findOne({ mid: req.headers.mid }, { payout_rsa_private_key: 1 }).lean()
			: null;
		const decryptedPayload = rsaDecryptMiddleware(req, privateKey?.payout_rsa_private_key);
		await extraLogger(reqId, orderContext, { decryptedPayload }, 'DECRYPT_PAYOUT_DATA_RES');
		return { status: true, data: decryptedPayload };
	} catch (error) {
		await extraLogger(
			null,
			{ merchant: { mid: req.headers?.mid || '' } },
			{ error: error.response?.data || error.message || error },
			'DECRYPT_PAYOUT_DATA_ERR',
			'ERROR'
		);
		return {
			status: false,
			message: error.response?.data?.message || error.message || 'Failed to decrypt payout data',
		};
	}
}

async function generateHashFromPayload({ payload, secretKey }) {
	return crypto.createHmac('sha256', Buffer.from(secretKey, 'utf8')).update(payload, 'utf8').digest('hex');
}

async function generatePayoutHashService(req) {
	try {
		console.log('Generating payout hash with request headers:', req.headers);
		console.log('Generating payout hash with request body:', req.body);
		const midVal = req.headers.mid;
		const passwordVal = req.headers.password;

		// Use 'merchantDoc' to avoid shadowing the top-level 'merchant' Mongoose model
		let merchantDoc = null;
		if (midVal) {
			merchantDoc = await merchant.findOne({ mid: midVal }, { payout_hash_secret: 1, payout_hash_payload: 1 }).lean();
		}
		console.log('Merchant config for hash generation:', merchantDoc);
		if (!merchantDoc || !merchantDoc.payout_hash_secret) {
			return { status: false, message: 'Merchant not found or payout hash secret missing' };
		}

		const keys = merchantDoc.payout_hash_payload.split('|').map((k) => k.trim());
		const body = req.body || {};

		const valueMap = {
			mid: midVal || '',
			password: passwordVal || '',
			secret_key: merchantDoc.payout_hash_secret,
		};

		const findValue = (key) => {
			const lk = key.toLowerCase();
			if (valueMap.hasOwnProperty(lk)) return valueMap[lk];
			const foundKey = Object.keys(body).find((bk) => bk.toLowerCase() === lk);
			return foundKey ? body[foundKey] : '';
		};

		const values = keys.map(findValue);
		const payload = values.join('|');
		console.log('Payload string for hash generation:', payload);
		const hash = await generateHashFromPayload({ payload, secretKey: merchantDoc.payout_hash_secret });
		console.log('Generated hash:', hash);
		return { status: true, hash: hash };
	} catch (err) {
		console.error('[generatePayoutHashService] error:', err.message || err);

		return { status: false, message: 'Failed to generate payout hash' };
	}
}

module.exports = {
	encryptionPayoutDataService,
	decryptionPayoutDataService,
	createPayoutService,
	processPayoutService,
	checkPayoutStatusService,
	checkMerchantBalanceService,
	checkLastTransactionsService,
	fetchContactsService,
	createContactService,
	fetchContactByIDService,
	createFundCardAccountService,
	createFundVPAaccountService,
	fetchAllFundAccountsService,
	fetchFundAccByIDService,
	createPayoutVPAaccountService,
	fetchAllPayoutsService,
	fetchPayoutByIDService,
	cancelQueuedPayoutsService,
	dashhPeAuthorizeService,
	dashhpeVerifyTokenService,
	accountGetBalanceService,
	addBeneficiaryService,
	getBeneficiaryService,
	getBeneficiaryIDService,
	removeBeneficiaryService,
	requestAsyncTransferService,
	getTransferStatusService,
	upiDetailsService,
	payoutProcessStatusService,
	checkBeneficiaryStatusService,
	getStatus,
	createFundBenAaccountService,
	createCIBRegistrationService,
	generatePayoutHashService,
	generateHashFromPayload,
};
