const { Console } = require('winston/lib/winston/transports/index.js');

const SubscriptionService = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const SubscriptionLogs = require('../../database/models/subscription_logs.js');

const createPlan = async (req, res, next) => {
	const createTime = Date.now();
	let createPlanResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required', {
				status: false,
				data: {},
				merchant_order_token: req.body.merchant_order_token,
				message: 'Invalid request, merchant_order_token required',
			});
		}

		req.body.merchant_order_token = 'ver_' + req.body.merchant_order_token;

		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: req.body.merchant_order_token,
				event_name: 'Create Plan payflow',
			},
			{ ref_no: 1 }
		);

		if (checkToken && checkToken.ref_no) {
			throw ApiError.badRequest('Duplicate Request', {
				status: false,
				data: {},
				merchant_order_token: req.body.merchant_order_token,
				message: 'Duplicate Request',
			});
		}

		createPlanResult = await SubscriptionService.createPlan(reqId, req.body, req.headers.mid);

		const responseTime = Date.now();

		// Log the transaction
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			'',
			createPlanResult?.data?.id || '',
			'',
			'Create Plan payflow',
			createPlanResult?.acq_req || '',
			createPlanResult?.acq_resp || '',
			req.body,
			createPlanResult,
			createPlanResult.success,
			createPlanResult.message,
			createTime,
			responseTime
		);

		if (createPlanResult.success) {
			return ApiResponse.success(res, createPlanResult.data, createPlanResult.message, createPlanResult.statusCode);
		} else {
			throw ApiError.badRequest(createPlanResult.message, createPlanResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			'',
			createPlanResult?.data?.id || '',
			'',
			'Create Plan payflow',
			createPlanResult?.acq_req || '',
			createPlanResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const fetchPlan = async (req, res, next) => {
	const createTime = Date.now();
	let fetchPlanResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		fetchPlanResult = await SubscriptionService.fetchPlan(reqId, req.body, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			'',
			req.body.plan_id || '',
			'',
			'Fetch Plan PayFlow',
			fetchPlanResult?.acq_req || '',
			fetchPlanResult?.acq_resp || '',
			req.body,
			fetchPlanResult,
			fetchPlanResult.success,
			fetchPlanResult.message,
			createTime,
			responseTime
		);

		if (fetchPlanResult.success) {
			return ApiResponse.success(res, fetchPlanResult.data, fetchPlanResult.message, fetchPlanResult.statusCode);
		} else {
			throw ApiError.badRequest(fetchPlanResult.message, fetchPlanResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			'',
			req.body.plan_id || '',
			'',
			'Fetch Plan PayFlow',
			fetchPlanResult?.acq_req || '',
			fetchPlanResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const createSubscription = async (req, res, next) => {
	const createTime = Date.now();
	let createSubscriptionResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		createSubscriptionResult = await SubscriptionService.createSubscription(reqId, req.body, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			createSubscriptionResult?.data?.id || '',
			createSubscriptionResult?.data?.plan_id || '',
			'',
			'Create Subscription PayFlow',
			createSubscriptionResult?.acq_req || '',
			createSubscriptionResult?.acq_resp || '',
			req.body,
			createSubscriptionResult,
			createSubscriptionResult.success,
			createSubscriptionResult.message,
			createTime,
			responseTime
		);

		if (createSubscriptionResult.success) {
			return ApiResponse.success(
				res,
				createSubscriptionResult.data,
				createSubscriptionResult.message,
				createSubscriptionResult.statusCode
			);
		} else {
			throw ApiError.badRequest(createSubscriptionResult.message, createSubscriptionResult.data);
		}
	} catch (err) {
		return next(err);
	}
};

const cancelSubscription = async (req, res, next) => {
	const createTime = Date.now();
	let cancelSubscriptionResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		await SubscriptionLogs.findOne(
			{
				ref_no: req.body.merchant_order_token,
				subscription_id: req.body.subscription_id,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{ ref_no: 1 }
		);

		cancelSubscriptionResult = await SubscriptionService.cancelSubscription(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id,
			'',
			'',
			'Cancel Subscription PayFlow',
			cancelSubscriptionResult?.acq_req || '',
			cancelSubscriptionResult?.acq_resp || '',
			req.body,
			cancelSubscriptionResult,
			cancelSubscriptionResult.success,
			cancelSubscriptionResult.message,
			createTime,
			responseTime
		);

		if (cancelSubscriptionResult.success) {
			return ApiResponse.success(
				res,
				cancelSubscriptionResult.data,
				cancelSubscriptionResult.message,
				cancelSubscriptionResult.statusCode
			);
		} else {
			throw ApiError.badRequest(cancelSubscriptionResult.message, cancelSubscriptionResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Cancel Subscription PayFlow',
			cancelSubscriptionResult?.acq_req || '',
			cancelSubscriptionResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const updateSubscription = async (req, res, next) => {
	const createTime = Date.now();
	let updateSubscriptionResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		updateSubscriptionResult = await SubscriptionService.updateSubscription(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id,
			'',
			'',
			'Update Subscription PayFlow',
			updateSubscriptionResult?.acq_req || '',
			updateSubscriptionResult?.acq_resp || '',
			req.body,
			updateSubscriptionResult,
			updateSubscriptionResult.success,
			updateSubscriptionResult.message,
			createTime,
			responseTime
		);

		if (updateSubscriptionResult.success) {
			return ApiResponse.success(
				res,
				updateSubscriptionResult.data,
				updateSubscriptionResult.message,
				updateSubscriptionResult.statusCode
			);
		} else {
			throw ApiError.badRequest(updateSubscriptionResult.message, updateSubscriptionResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Update Subscription PayFlow',
			updateSubscriptionResult?.acq_req || '',
			updateSubscriptionResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const fetchSubscription = async (req, res, next) => {
	const createTime = Date.now();
	let fetchSubscriptionResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		fetchSubscriptionResult = await SubscriptionService.fetchSubscription(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id || '',
			'',
			'',
			'Fetch Subscription PayFlow',
			fetchSubscriptionResult?.acq_req || '',
			fetchSubscriptionResult?.acq_resp || '',
			req.body,
			fetchSubscriptionResult,
			fetchSubscriptionResult.success,
			fetchSubscriptionResult.message,
			createTime,
			responseTime
		);

		if (fetchSubscriptionResult.success) {
			return ApiResponse.success(
				res,
				fetchSubscriptionResult.data,
				fetchSubscriptionResult.message,
				fetchSubscriptionResult.statusCode
			);
		} else {
			throw ApiError.badRequest(fetchSubscriptionResult.message, fetchSubscriptionResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Fetch Subscription PayFlow',
			fetchSubscriptionResult?.acq_req || '',
			fetchSubscriptionResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const pauseSubscription = async (req, res, next) => {
	const createTime = Date.now();
	let pauseSubscriptionResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		pauseSubscriptionResult = await SubscriptionService.pauseSubscription(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id,
			'',
			'',
			'Pause Subscription PayFlow',
			pauseSubscriptionResult?.acq_req || '',
			pauseSubscriptionResult?.acq_resp || '',
			req.body,
			pauseSubscriptionResult,
			pauseSubscriptionResult.success,
			pauseSubscriptionResult.message,
			createTime,
			responseTime
		);

		if (pauseSubscriptionResult.success) {
			return ApiResponse.success(
				res,
				pauseSubscriptionResult.data,
				pauseSubscriptionResult.message,
				pauseSubscriptionResult.statusCode
			);
		} else {
			throw ApiError.badRequest(pauseSubscriptionResult.message, pauseSubscriptionResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Pause Subscription PayFlow',
			pauseSubscriptionResult?.acq_req || '',
			pauseSubscriptionResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const resumeSubscription = async (req, res, next) => {
	const createTime = Date.now();
	let resumeSubscriptionResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		resumeSubscriptionResult = await SubscriptionService.resumeSubscription(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id,
			'',
			'',
			'Resume Subscription PayFlow',
			resumeSubscriptionResult?.acq_req || '',
			resumeSubscriptionResult?.acq_resp || '',
			req.body,
			resumeSubscriptionResult,
			resumeSubscriptionResult.success,
			resumeSubscriptionResult.message,
			createTime,
			responseTime
		);

		if (resumeSubscriptionResult.success) {
			return ApiResponse.success(
				res,
				resumeSubscriptionResult.data,
				resumeSubscriptionResult.message,
				resumeSubscriptionResult.statusCode
			);
		} else {
			throw ApiError.badRequest(resumeSubscriptionResult.message, resumeSubscriptionResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Resume Subscription PayFlow',
			resumeSubscriptionResult?.acq_req || '',
			resumeSubscriptionResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const subscriptionInvoice = async (req, res, next) => {
	const createTime = Date.now();
	let subscriptionInvoiceResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		subscriptionInvoiceResult = await SubscriptionService.subscriptionInvoice(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id,
			'',
			'',
			'Subscription Invoice PayFlow',
			subscriptionInvoiceResult?.acq_req || '',
			subscriptionInvoiceResult?.acq_resp || '',
			req.body,
			subscriptionInvoiceResult,
			subscriptionInvoiceResult.success,
			subscriptionInvoiceResult.message,
			createTime,
			responseTime
		);

		if (subscriptionInvoiceResult.success) {
			return ApiResponse.success(
				res,
				subscriptionInvoiceResult.data,
				subscriptionInvoiceResult.message,
				subscriptionInvoiceResult.statusCode
			);
		} else {
			throw ApiError.badRequest(subscriptionInvoiceResult.message, subscriptionInvoiceResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Subscription Invoice PayFlow',
			subscriptionInvoiceResult?.acq_req || '',
			subscriptionInvoiceResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const fetchPendingUpdate = async (req, res, next) => {
	const createTime = Date.now();
	let fetchPendingUpdateResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		fetchPendingUpdateResult = await SubscriptionService.fetchPendingUpdate(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id,
			'',
			'',
			'Fetch Pending Update',
			fetchPendingUpdateResult?.acq_req || '',
			fetchPendingUpdateResult?.acq_resp || '',
			req.body,
			fetchPendingUpdateResult,
			fetchPendingUpdateResult.success,
			fetchPendingUpdateResult.message,
			createTime,
			responseTime
		);

		if (fetchPendingUpdateResult.success) {
			return ApiResponse.success(
				res,
				fetchPendingUpdateResult.data,
				fetchPendingUpdateResult.message,
				fetchPendingUpdateResult.statusCode
			);
		} else {
			throw ApiError.badRequest(fetchPendingUpdateResult.message, fetchPendingUpdateResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Fetch Pending Update',
			fetchPendingUpdateResult?.acq_req || '',
			fetchPendingUpdateResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const cancelUpdate = async (req, res, next) => {
	const createTime = Date.now();
	let cancelUpdateResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		cancelUpdateResult = await SubscriptionService.cancelUpdate(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id,
			'',
			'',
			'Cancel subscription update',
			cancelUpdateResult?.acq_req || '',
			cancelUpdateResult?.acq_resp || '',
			req.body,
			cancelUpdateResult,
			cancelUpdateResult.success,
			cancelUpdateResult.message,
			createTime,
			responseTime
		);

		if (cancelUpdateResult.success) {
			return ApiResponse.success(
				res,
				cancelUpdateResult.data,
				cancelUpdateResult.message,
				cancelUpdateResult.statusCode
			);
		} else {
			throw ApiError.badRequest(cancelUpdateResult.message, cancelUpdateResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Cancel subscription update',
			cancelUpdateResult?.acq_req || '',
			cancelUpdateResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const deleteOffer = async (req, res, next) => {
	const createTime = Date.now();
	let deleteOfferResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		deleteOfferResult = await SubscriptionService.deleteOffer(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id,
			'',
			'',
			'Delete offer',
			deleteOfferResult?.acq_req || '',
			deleteOfferResult?.acq_resp || '',
			req.body,
			deleteOfferResult,
			deleteOfferResult.success,
			deleteOfferResult.message,
			createTime,
			responseTime
		);

		if (deleteOfferResult.success) {
			return ApiResponse.success(res, deleteOfferResult.data, deleteOfferResult.message, deleteOfferResult.statusCode);
		} else {
			throw ApiError.badRequest(deleteOfferResult.message, deleteOfferResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			'',
			'Delete offer',
			deleteOfferResult?.acq_req || '',
			deleteOfferResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const createAddOn = async (req, res, next) => {
	const createTime = Date.now();
	let createAddOnResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		createAddOnResult = await SubscriptionService.createAddOn(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			req.body.subscription_id || '',
			'',
			createAddOnResult?.data?.id || '',
			'Create AddOn',
			createAddOnResult?.acq_req || '',
			createAddOnResult?.acq_resp || '',
			req.body,
			createAddOnResult,
			createAddOnResult.success,
			createAddOnResult.message,
			createTime,
			responseTime
		);

		if (createAddOnResult.success) {
			return ApiResponse.success(res, createAddOnResult.data, createAddOnResult.message, createAddOnResult.statusCode);
		} else {
			throw ApiError.badRequest(createAddOnResult.message, createAddOnResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			req.body.subscription_id || '',
			'',
			createAddOnResult?.data?.id || '',
			'Create AddOn',
			createAddOnResult?.acq_req || '',
			createAddOnResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const fetchAddOn = async (req, res, next) => {
	const createTime = Date.now();
	let fetchAddOnResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		fetchAddOnResult = await SubscriptionService.fetchAddOn(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			'',
			'',
			'',
			'Fetch AddOn',
			fetchAddOnResult?.acq_req || '',
			fetchAddOnResult?.acq_resp || '',
			req.body,
			fetchAddOnResult,
			fetchAddOnResult.success,
			fetchAddOnResult.message,
			createTime,
			responseTime
		);

		if (fetchAddOnResult.success) {
			return ApiResponse.success(res, fetchAddOnResult.data, fetchAddOnResult.message, fetchAddOnResult.statusCode);
		} else {
			throw ApiError.badRequest(fetchAddOnResult.message, fetchAddOnResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			'',
			'',
			'',
			'Fetch AddOn',
			fetchAddOnResult?.acq_req || '',
			fetchAddOnResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

const deleteAddOn = async (req, res, next) => {
	const createTime = Date.now();
	let deleteAddOnResult;
	const reqId = req.requestId;

	try {
		const merchantToken = req.body.merchant_order_token;
		if (!merchantToken) {
			throw ApiError.badRequest('Invalid request, merchant_order_token required');
		}

		deleteAddOnResult = await SubscriptionService.deleteAddOn(reqId, req, req.headers.mid);

		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token,
			'',
			'',
			req.body.addOn_id,
			'Delete AddOn',
			deleteAddOnResult?.acq_req || '',
			deleteAddOnResult?.acq_resp || '',
			req.body,
			deleteAddOnResult,
			deleteAddOnResult.success,
			deleteAddOnResult.message,
			createTime,
			responseTime
		);

		if (deleteAddOnResult.success) {
			return ApiResponse.success(res, deleteAddOnResult.data, deleteAddOnResult.message, deleteAddOnResult.statusCode);
		} else {
			throw ApiError.badRequest(deleteAddOnResult.message, deleteAddOnResult.data);
		}
	} catch (err) {
		const responseTime = Date.now();
		await logSubscriptionTransaction(
			req.body.merchant_order_token || '',
			'',
			'',
			req.body.addOn_id || '',
			'Delete AddOn',
			deleteAddOnResult?.acq_req || '',
			deleteAddOnResult?.acq_resp || '',
			req.body,
			{ success: false, message: err.message },
			false,
			err.message,
			createTime,
			responseTime
		);
		return next(err);
	}
};

// Helper function for logging
async function logSubscriptionTransaction( //NOSONAR
	refNo,
	subscriptionId,
	planId,
	addOnId,
	eventName,
	acqReq,
	acqResp,
	reqBody,
	response,
	status,
	message,
	createTime,
	responseTime
) {
	//NOSONAR
	try {
		// Implement your subscription logging logic here
		const logData = new SubscriptionLogs({
			ref_no: refNo,
			subscription_id: subscriptionId,
			plan_id: planId,
			addOn_id: addOnId,
			event_name: eventName,
			acq_req: acqReq,
			acq_resp: acqResp,
			req_body: reqBody,
			response: response,
			status: status.toString(),
			message: message,
			create_time: new Date(createTime),
			response_time: new Date(responseTime),
		});

		await logData.save();
	} catch (error) {
		console.error('Error logging subscription transaction:', error);
	}
}

module.exports = {
	createPlan,
	fetchPlan,
	createSubscription,
	cancelSubscription,
	updateSubscription,
	fetchSubscription,
	pauseSubscription,
	resumeSubscription,
	subscriptionInvoice,
	fetchPendingUpdate,
	cancelUpdate,
	deleteOffer,
	createAddOn,
	fetchAddOn,
	deleteAddOn,
};
