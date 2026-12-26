const { date } = require('zod');

const Acquirer = require('../../database/models/acquirer.js');
const Merchant = require('../../database/models/merchant.js');
const SubscriptionLogs = require('../../database/models/subscription_logs.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { AcquirerFactory } = require('../payment/acquirers/AcquirerFactory.js');

async function createPlan(reqId, reqBody, merchantId) {
	try {
		const createPlanMerchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!createPlanMerchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'Merchant not found',
				},
			};
		}

		if (!createPlanMerchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = createPlanMerchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'No active acquirer found',
				},
			};
		}

		const acqInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acqInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acqInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acqInfo.type}`,
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: `Invalid acquirer type format: ${acqInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();

		if (!['SEAMLESS', 'NONSEAMLESS'].includes(formattedMode)) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid mode for acquirer: ${formattedMode}`,
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: `Invalid mode for acquirer: ${formattedMode}`,
				},
			};
		}

		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);

		let createplan = await client.createPlan(reqId, reqBody, activeAcquirer.credential);
		if (createplan.status) {
			createplan.acq_resp = {
				...createplan.acq_resp,
				status: createplan.status,
				merchant_order_token: reqBody.merchant_order_token,
				message: createplan.message,
			};
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: createplan.acq_resp,
				message: createplan.message,
				acq_req: createplan.acq_req,
				acq_resp: createplan.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in create plan: ${createplan.message}`,
				acq_req: createplan.acq_req,
				acq_resp: createplan.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: `Error in create plan: ${createplan.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in createPlan service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in create plan: ${error.message}`,
			data: {
				status: false,
				data: {},
				merchant_order_token: reqBody.merchant_order_token,
			},
		};
	}
}

async function fetchPlan(reqId, reqBody, merchantId) {
	try {
		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcq = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcq) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcq.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		let fetchPlanResult = await client.fetchPlan(reqId, reqBody, activeAcq.credential);
		if (fetchPlanResult.status) {
			fetchPlanResult.acq_resp = {
				...fetchPlanResult.acq_resp,
				status: fetchPlanResult.status,
				merchant_order_token: reqBody.merchant_order_token,
				message: fetchPlanResult.message,
			};
		}
		if (fetchPlanResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: fetchPlanResult.acq_resp,
				message: 'Plan fetch successfully',
				acq_req: fetchPlanResult.acq_req,
				acq_resp: fetchPlanResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in fetch plan: ${fetchPlanResult.message}`,
				acq_req: fetchPlanResult.acq_req,
				acq_resp: fetchPlanResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: `Error in fetch plan: ${fetchPlanResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in fetchPlan service:', error);
		return {
			success: false,
			data: {},
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in fetch plan: ${error.message}`,
		};
	}
}

async function createSubscription(reqId, reqBody, merchantId) {
	try {
		if (reqBody.customer_notify) {
			if (reqBody.notify_info && (!reqBody.notify_info.notify_email || !reqBody.notify_info.notify_phone)) {
				return {
					success: false,
					statusCode: HttpStatus.BAD_REQUEST,
					message: 'Email and phone number is required to notify',
					data: {
						status: false,
						data: {},
						merchant_order_token: reqBody.merchant_order_token,
						message: 'Email and phone number is required to notify',
					},
				};
			}
		}
		// Duplicate Request check
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: reqBody.merchant_order_token,
				event_name: 'Create Subscription PayFlow',
			},
			{ ref_no: 1 }
		);

		if (checkToken && checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Duplicate Request',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token, // <-- Add here
					message: 'Duplicate Request',
				},
			};
		}
		const subscriptionMerchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!subscriptionMerchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'Merchant not found',
				},
			};
		}

		if (!subscriptionMerchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = subscriptionMerchantInfo.acquirers.find((acq) => acq.status === true);
		const acurierInfo = await Acquirer.findById(activeAcquirer.name);

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);

		const createSubscriptionResult = await client.createSubscription(reqId, reqBody, activeAcquirer.credential);
		if (createSubscriptionResult.status) {
			createSubscriptionResult.acq_resp = {
				...createSubscriptionResult.acq_resp,
				status: createSubscriptionResult.status,
				merchant_order_token: reqBody.merchant_order_token,
				message: createSubscriptionResult.message,
			};
		}
		if (createSubscriptionResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: createSubscriptionResult.acq_resp,
				message: 'Subscription created successfully',
				acq_req: createSubscriptionResult.acq_req,
				acq_resp: createSubscriptionResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in create subscription: ${createSubscriptionResult.message}`,
				acq_req: createSubscriptionResult.acq_req,
				acq_resp: createSubscriptionResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: reqBody.merchant_order_token,
					message: `Error in create subscription: ${createSubscriptionResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in createSubscription service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in create subscription: ${error.message}`,
			data: {
				status: false,
				data: {},
				merchant_order_token: reqBody.merchant_order_token,
			},
		};
	}
}

// Add other functions following the same pattern...
async function cancelSubscription(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const cancelSubscriptionMerchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!cancelSubscriptionMerchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: '',
				data: {
					status: false,
					data: {},
					merchant_order_token: cancelSubscriptionMerchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: cancelSubscriptionMerchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found with given merchant_order_token and subscription_id',
				merchant_order_token: cancelSubscriptionMerchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: cancelSubscriptionMerchantToken,
					message: 'No subscription found with given merchant_order_token and subscription_id',
				},
			};
		}

		const cancelSubscriptionMerchantInfo = await Merchant.findOne(
			{ mid: merchantId },
			{ acquirers: 1, is_subscription: 1 }
		);

		if (!cancelSubscriptionMerchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: cancelSubscriptionMerchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: cancelSubscriptionMerchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!cancelSubscriptionMerchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: cancelSubscriptionMerchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: cancelSubscriptionMerchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = cancelSubscriptionMerchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: cancelSubscriptionMerchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: cancelSubscriptionMerchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: cancelSubscriptionMerchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: cancelSubscriptionMerchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: cancelSubscriptionMerchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: cancelSubscriptionMerchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const cancelSubscriptionResult = await client.cancelSubscription(reqId, req, activeAcquirer.credential);
		if (cancelSubscriptionResult.status) {
			cancelSubscriptionResult.acq_resp = {
				...cancelSubscriptionResult.acq_resp,
				status: cancelSubscriptionResult.status,
				merchant_order_token: cancelSubscriptionMerchantToken,
				message: cancelSubscriptionResult.message,
			};
		}
		if (cancelSubscriptionResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: cancelSubscriptionResult.acq_resp,
				message: 'Subscription cancelled successfully',
				merchant_order_token: cancelSubscriptionMerchantToken,
				acq_req: cancelSubscriptionResult.acq_req,
				acq_resp: cancelSubscriptionResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in cancel subscription: ${cancelSubscriptionResult.message}`,
				merchant_order_token: cancelSubscriptionMerchantToken,
				acq_req: cancelSubscriptionResult.acq_req,
				acq_resp: cancelSubscriptionResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: cancelSubscriptionMerchantToken,
					message: `Error in cancel subscription: ${cancelSubscriptionResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in cancelSubscription service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in cancel subscription: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body.merchant_order_token,
				message: 'Error in fetch cancel update subscriptions: ' + error,
			},
		};
	}
}

async function updateSubscription(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: '',
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found with given merchant_order_token and subscription_id',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No subscription found with given merchant_order_token and subscription_id',
				},
			};
		}

		const updateSubMerchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!updateSubMerchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!updateSubMerchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = updateSubMerchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const updateSubscriptionResult = await client.updateSubscription(reqId, req, activeAcquirer.credential);
		if (updateSubscriptionResult.status) {
			updateSubscriptionResult.acq_resp = {
				...updateSubscriptionResult.acq_resp,
				status: updateSubscriptionResult.status,
				merchant_order_token: merchantToken,
				message: updateSubscriptionResult.message,
			};
		}
		if (updateSubscriptionResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: updateSubscriptionResult.acq_resp,
				message: 'Subscription updated successfully',
				merchant_order_token: merchantToken,
				acq_req: updateSubscriptionResult.acq_req,
				acq_resp: updateSubscriptionResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in update subscription: ${updateSubscriptionResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: updateSubscriptionResult.acq_req,
				acq_resp: updateSubscriptionResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in update subscription: ${updateSubscriptionResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in updateSubscription service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in update subscription: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in update subscription: ${error.message}`,
			},
		};
	}
}

async function fetchSubscription(reqId, req, merchantId) {
	try {
		const fetchSubMerchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!fetchSubMerchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				data: {
					status: false,
					data: {},
					merchant_order_token: req.body.merchant_order_token,
					message: 'Merchant not found',
				},
			};
		}

		if (!fetchSubMerchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				data: {
					status: false,
					data: {},
					merchant_order_token: req.body.merchant_order_token,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = fetchSubMerchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				data: {
					status: false,
					data: {},
					merchant_order_token: req.body.merchant_order_token,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				data: {
					status: false,
					data: {},
					merchant_order_token: req.body.merchant_order_token,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				data: {
					status: false,
					data: {},
					merchant_order_token: req.body.merchant_order_token,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const fetchSubscriptionResult = await client.fetchSubscription(reqId, req, activeAcquirer.credential);
		if (fetchSubscriptionResult.status) {
			fetchSubscriptionResult.acq_resp = {
				...fetchSubscriptionResult.acq_resp,
				status: fetchSubscriptionResult.status,
				merchant_order_token: req.body.merchant_order_token,
				message: fetchSubscriptionResult.message,
			};
		}
		if (fetchSubscriptionResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: fetchSubscriptionResult.acq_resp,
				message: 'Subscription fetched successfully',
				acq_req: fetchSubscriptionResult.acq_req,
				acq_resp: fetchSubscriptionResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in fetch subscription: ${fetchSubscriptionResult.message}`,
				acq_req: fetchSubscriptionResult.acq_req,
				acq_resp: fetchSubscriptionResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: req.body.merchant_order_token,
					message: `Error in fetch subscription: ${fetchSubscriptionResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in fetchSubscription service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in fetch subscription: ${error.message}`,
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body.merchant_order_token,
				message: `Error in fetch subscription: ${error.message}`,
			},
		};
	}
}

async function pauseSubscription(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: '',
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found for given merchant_order_token and subscription_id',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No subscription found for given merchant_order_token and subscription_id',
				},
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const pauseSubscriptionResult = await client.pauseSubscription(reqId, req, activeAcquirer.credential);
		if (pauseSubscriptionResult.status) {
			pauseSubscriptionResult.acq_resp = {
				...pauseSubscriptionResult.acq_resp,
				status: pauseSubscriptionResult.status,
				merchant_order_token: merchantToken,
				message: pauseSubscriptionResult.message,
			};
		}
		if (pauseSubscriptionResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: pauseSubscriptionResult.acq_resp,
				message: 'Subscription paused successfully',
				merchant_order_token: merchantToken,
				acq_req: pauseSubscriptionResult.acq_req,
				acq_resp: pauseSubscriptionResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in pause subscription: ${pauseSubscriptionResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: pauseSubscriptionResult.acq_req,
				acq_resp: pauseSubscriptionResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in pause subscription: ${pauseSubscriptionResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in pauseSubscription service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in pause subscription: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in pause subscription: ${error.message}`,
			},
		};
	}
}

async function resumeSubscription(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: '',
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found with given merchant_order_token and subscription_id',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No subscription found with given merchant_order_token and subscription_id',
				},
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const resumeSubscriptionResult = await client.resumeSubscription(reqId, req, activeAcquirer.credential);

		if (resumeSubscriptionResult.status) {
			resumeSubscriptionResult.acq_resp = {
				...resumeSubscriptionResult.acq_resp,
				status: resumeSubscriptionResult.status,
				merchant_order_token: merchantToken,
				message: resumeSubscriptionResult.message,
			};
		}

		if (resumeSubscriptionResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: resumeSubscriptionResult.acq_resp,
				message: 'Subscription resumed successfully',
				merchant_order_token: merchantToken,
				acq_req: resumeSubscriptionResult.acq_req,
				acq_resp: resumeSubscriptionResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in resume subscription: ${resumeSubscriptionResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: resumeSubscriptionResult.acq_req,
				acq_resp: resumeSubscriptionResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in resume subscription: ${resumeSubscriptionResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in resumeSubscription service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in resume subscription: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in resume subscription: ${error.message}`,
			},
		};
	}
}

async function subscriptionInvoice(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found for given merchant_order_token and subscription_id',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No subscription found for given merchant_order_token and subscription_id',
				},
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const subscriptionInvoiceResult = await client.subscriptionInvoice(reqId, req, activeAcquirer.credential);
		if (subscriptionInvoiceResult.status) {
			subscriptionInvoiceResult.acq_resp = {
				...subscriptionInvoiceResult.acq_resp,
				status: subscriptionInvoiceResult.status,
				merchant_order_token: merchantToken,
				message: subscriptionInvoiceResult.message,
			};
		}

		if (subscriptionInvoiceResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: subscriptionInvoiceResult.acq_resp,
				message: 'Subscription invoice fetched successfully',
				merchant_order_token: merchantToken,
				acq_req: subscriptionInvoiceResult.acq_req,
				acq_resp: subscriptionInvoiceResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in fetching subscription invoice: ${subscriptionInvoiceResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: subscriptionInvoiceResult.acq_req,
				acq_resp: subscriptionInvoiceResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in fetching subscription invoice: ${subscriptionInvoiceResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in subscriptionInvoice service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in fetching subscription invoice: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in fetching subscription invoice: ${error.message}`,
			},
		};
	}
}

async function fetchPendingUpdate(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found for given merchant_order_token and subscription_id',
				merchant_order_token: merchantToken,
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const fetchPendingUpdateResult = await client.fetchPendingUpdate(reqId, req, activeAcquirer.credential);

		if (fetchPendingUpdateResult.status) {
			fetchPendingUpdateResult.acq_resp = {
				...fetchPendingUpdateResult.acq_resp,
				status: fetchPendingUpdateResult.status,
				merchant_order_token: merchantToken,
				message: fetchPendingUpdateResult.message,
			};
		}

		if (fetchPendingUpdateResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: fetchPendingUpdateResult.acq_resp,
				message: 'Pending updates fetched successfully',
				merchant_order_token: merchantToken,
				acq_req: fetchPendingUpdateResult.acq_req,
				acq_resp: fetchPendingUpdateResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in fetching pending updates: ${fetchPendingUpdateResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: fetchPendingUpdateResult.acq_req,
				acq_resp: fetchPendingUpdateResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in fetching pending updates: ${fetchPendingUpdateResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in fetchPendingUpdate service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in fetching pending updates: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in fetching pending updates: ${error.message}`,
			},
		};
	}
}

async function cancelUpdate(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found for given merchant_order_token and subscription_id',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No subscription found for given merchant_order_token and subscription_id',
				},
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const cancelUpdateResult = await client.cancelUpdate(reqId, req, activeAcquirer.credential);

		if (cancelUpdateResult.status) {
			cancelUpdateResult.acq_resp = {
				...cancelUpdateResult.acq_resp,
				status: cancelUpdateResult.status,
				merchant_order_token: merchantToken,
				message: cancelUpdateResult.message,
			};
		}

		if (cancelUpdateResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: cancelUpdateResult.acq_resp,
				message: 'Scheduled changes cancelled successfully',
				merchant_order_token: merchantToken,
				acq_req: cancelUpdateResult.acq_req,
				acq_resp: cancelUpdateResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in cancelling scheduled changes: ${cancelUpdateResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: cancelUpdateResult.acq_req,
				acq_resp: cancelUpdateResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in cancelling scheduled changes: ${cancelUpdateResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in cancelUpdate service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in cancelling scheduled changes: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in cancelling scheduled changes: ${error.message}`,
			},
		};
	}
}

async function deleteOffer(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: '',
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found for given merchant_order_token and subscription_id',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No subscription found for given merchant_order_token and subscription_id',
				},
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const deleteOfferResult = await client.deleteOffer(reqId, req, activeAcquirer.credential);
		if (deleteOfferResult.status) {
			deleteOfferResult.acq_resp = {
				...deleteOfferResult.acq_resp,
				status: deleteOfferResult.status,
				merchant_order_token: merchantToken,
				message: deleteOfferResult.message,
			};
		}

		if (deleteOfferResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: deleteOfferResult.acq_resp,
				message: 'Subscription offer deleted successfully',
				merchant_order_token: merchantToken,
				acq_req: deleteOfferResult.acq_req,
				acq_resp: deleteOfferResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in subscription offer delete: ${deleteOfferResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: deleteOfferResult.acq_req,
				acq_resp: deleteOfferResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in subscription offer delete: ${deleteOfferResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in deleteOffer service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in subscription offer delete: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in subscription offer delete: ${error.message}`,
			},
		};
	}
}

async function createAddOn(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		// Check if subscription exists with given token and subscription_id
		const subscriptionId = req.body?.subscription_id || req.subscription_id;
		if (!subscriptionId) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, subscription_id required',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, subscription_id required',
				},
			};
		}

		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				subscription_id: subscriptionId,
				event_name: 'Create Subscription PayFlow',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No subscription found for given merchant_order_token and subscription_id',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No subscription found for given merchant_order_token and subscription_id',
				},
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const createAddOnResult = await client.createAddOn(reqId, req, activeAcquirer.credential);
		if (createAddOnResult.status) {
			createAddOnResult.acq_resp = {
				...createAddOnResult.acq_resp,
				status: createAddOnResult.status,
				merchant_order_token: merchantToken,
				message: createAddOnResult.message,
			};
		}

		if (createAddOnResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: createAddOnResult.acq_resp,
				message: 'AddOn created successfully',
				merchant_order_token: merchantToken,
				acq_req: createAddOnResult.acq_req,
				acq_resp: createAddOnResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in create addOn: ${createAddOnResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: createAddOnResult.acq_req,
				acq_resp: createAddOnResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in create addOn: ${createAddOnResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in createAddOn service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in create addOn: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in create addOn: ${error.message}`,
			},
		};
	}
}

async function fetchAddOn(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, merchant_order_token required',
				},
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const fetchAddOnResult = await client.fetchAddOn(reqId, req, activeAcquirer.credential);

		if (fetchAddOnResult.status) {
			fetchAddOnResult.acq_resp = {
				...fetchAddOnResult.acq_resp,
				status: fetchAddOnResult.status,
				merchant_order_token: merchantToken,
				message: fetchAddOnResult.message,
			};
		}

		if (fetchAddOnResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: fetchAddOnResult.acq_resp,
				message: 'AddOn fetched successfully',
				merchant_order_token: merchantToken,
				acq_req: fetchAddOnResult.acq_req,
				acq_resp: fetchAddOnResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in fetch addOn: ${fetchAddOnResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: fetchAddOnResult.acq_req,
				acq_resp: fetchAddOnResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in fetch addOn: ${fetchAddOnResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in fetchAddOn service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in fetch addOn: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in fetch addOn: ${error.message}`,
			},
		};
	}
}

async function deleteAddOn(reqId, req, merchantId) {
	try {
		// Validate merchant_order_token
		const merchantToken = req.body?.merchant_order_token || req.merchant_order_token;
		if (!merchantToken) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, merchant_order_token required',
				merchant_order_token: '',
			};
		}

		// Validate addOn_id
		const addOnId = req.body?.addOn_id || req.addOn_id;
		if (!addOnId) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'Invalid request, addOn_id required',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Invalid request, addOn_id required',
				},
			};
		}

		// Check if addOn exists with given token and addOn_id
		const checkToken = await SubscriptionLogs.findOne(
			{
				ref_no: merchantToken,
				addOn_id: addOnId,
				event_name: 'Create AddOn',
				status: 'true',
			},
			{
				ref_no: 1,
			}
		);

		if (!checkToken || !checkToken.ref_no) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'No addOn found for given merchant_order_token and addOn_id',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No addOn found for given merchant_order_token and addOn_id',
				},
			};
		}

		const merchantInfo = await Merchant.findOne({ mid: merchantId }, { acquirers: 1, is_subscription: 1 });

		if (!merchantInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Merchant not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant not found',
				},
			};
		}

		if (!merchantInfo.is_subscription) {
			return {
				success: false,
				statusCode: HttpStatus.FORBIDDEN,
				message: 'Merchant is not eligible for subscription',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Merchant is not eligible for subscription',
				},
			};
		}

		const activeAcquirer = merchantInfo.acquirers.find((acq) => acq.status === true);
		if (!activeAcquirer) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: 'No active acquirer found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'No active acquirer found',
				},
			};
		}

		const acurierInfo = await Acquirer.findById(activeAcquirer.name);
		if (!acurierInfo) {
			return {
				success: false,
				statusCode: HttpStatus.NOT_FOUND,
				message: 'Acquirer details not found',
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: 'Acquirer details not found',
				},
			};
		}

		const [acq, mode] = (acurierInfo?.type ?? '').split('.');
		if (!acq || !mode) {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Invalid acquirer type format: ${acurierInfo.type}`,
				merchant_order_token: merchantToken,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Invalid acquirer type format: ${acurierInfo.type}`,
				},
			};
		}

		const formattedMode = mode.toUpperCase();
		const client = AcquirerFactory.getClient(acq.toUpperCase(), formattedMode);
		const deleteAddOnResult = await client.deleteAddOn(reqId, req, activeAcquirer.credential);

		if (deleteAddOnResult.status) {
			deleteAddOnResult.acq_resp = {
				...deleteAddOnResult.acq_resp,
				status: deleteAddOnResult.status,
				merchant_order_token: merchantToken,
				message: deleteAddOnResult.message,
			};
		}

		if (deleteAddOnResult.status) {
			return {
				success: true,
				statusCode: HttpStatus.OK,
				data: deleteAddOnResult.acq_resp,
				message: 'AddOn deleted successfully',
				merchant_order_token: merchantToken,
				acq_req: deleteAddOnResult.acq_req,
				acq_resp: deleteAddOnResult.acq_resp,
			};
		} else {
			return {
				success: false,
				statusCode: HttpStatus.BAD_REQUEST,
				message: `Error in delete addOn: ${deleteAddOnResult.message}`,
				merchant_order_token: merchantToken,
				acq_req: deleteAddOnResult.acq_req,
				acq_resp: deleteAddOnResult.acq_resp,
				data: {
					status: false,
					data: {},
					merchant_order_token: merchantToken,
					message: `Error in delete addOn: ${deleteAddOnResult.message}`,
				},
			};
		}
	} catch (error) {
		console.error('Error in deleteAddOn service:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: `Error in delete addOn: ${error.message}`,
			merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
			data: {
				status: false,
				data: {},
				merchant_order_token: req.body?.merchant_order_token || req.merchant_order_token || '',
				message: `Error in delete addOn: ${error.message}`,
			},
		};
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
