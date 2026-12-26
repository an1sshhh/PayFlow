const {
	createPaymentIntent,
	createDirectSeamlessIntent,
	checkPaymentStatus,
	createSeamlessPayment,
	getOffersFromService,
	validateOffer,
	transactionStatusService,
	walletsListService,
	nbListService,
	processOrderQRService,
	paymentMailConfirmationService,
	processOrderService,
	createTestPaymentIntent,
	saveToken,
	getCardToken,
	rsaDecryption,
	saveCardWithHtml,
	saveCardIntent,
	rsaEncryption,
	blockCard,
	qpayWebhookService,
	retryIntentService,
	getCustomerCardListService,
	getBinListService,
	acquirerAuthAndCaptureService,
	verifyVPAService,
	seamlessPaymentRenderService,
	refundOrderService,
	refundOrderv1Service,
	refundOrderv12Service,
	refundOrderv11Service,
	refundStatusService,
	validateBinService,
	newValidateBinService,
	txnCancelledByUserService,
	createReconTxn,
	redemptionDetailsService,
	getVacCardDetailsService,
	getBalanceSessionService,
	// generate hash for testing
	// generate hash for testing (moved to shared utils)
} = require('./service.js');
const { recordLimitSkip } = require('./statusCheckLimit.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const Merchant = require('../../database/models/merchant.js');
const { validateDirectIntent } = require('../../schema/directIntent.js');
const { logType } = require('../../shared/loggers/types.js');
const { generateHashFromPayload } = require('../../shared/utils/hash.js');
const { extractIp, enrichLogWithOrder } = require('../../shared/utils/index.js');
const { maskSensitiveData } = require('../../shared/utils/maskSensitiveData.js');
const { reportedClientIp } = require('../../shared/utils/txnIpAudit.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');
const { StepStatus } = require('../../types/stepStatus.js');

const createIntent = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const ip = extractIp(req);
		const result = await createPaymentIntent({
			data: req.body,
			ip,
			host: req.headers.host,
			reqId,
			useragent: req.headers['user-agent'],
			xClientIpAddress: reportedClientIp(req),
		});
		const { order, ...otherData } = result;
		if (!result?.response?.status) {
			await enrichLogWithOrder(order, res, req.body, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest('Failed to create payment intent', result.response);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound('Order not found for payment intent', result.response);
			} else if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal('Internal server error while creating payment intent', result.response);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized('Unauthorized access to create payment intent', result.response);
			} else if (result.statusCode === HttpStatus.CONFLICT) {
				throw ApiError.conflict('Order created with same merchant order token. Duplicate Request', result.response);
			} else if (result.statusCode === HttpStatus.NOT_ACCEPTABLE) {
				throw ApiError.notAcceptable(
					'Order created with same merchant order token. Duplicate Request',
					result.response
				);
			}
			throw ApiError.internal('Failed to create payment intent', result.response);
		} else {
			await enrichLogWithOrder(order, res, undefined, undefined, result.stepStatus);
			ApiResponse.success(res, result.response, 'Order created');
		}
	} catch (error) {
		next(error);
	}
};

/**
 * POST /api/payment/intents/direct
 * Direct (S2S) UrbanLedger seamless intent: merchant sends raw card details in
 * the request; the order is created and charged in one call, returning the 3DS
 * redirect. No hosted card-entry page, no card tokenization.
 */
const createDirectIntent = async (req, res, next) => {
	try {
		const cardValidation = validateDirectIntent(req.body);
		if (!cardValidation.success) {
			throw ApiError.badRequest(cardValidation.message, { status: false, message: cardValidation.message });
		}

		const reqId = req.requestId;
		const ip = extractIp(req);

		// Keep card_details out of the order body so it is never persisted/encrypted.
		const body = { ...req.body };
		delete body.card_details;

		const result = await createDirectSeamlessIntent({
			data: body,
			card_details: cardValidation.data.card_details,
			ip,
			host: req.headers.host,
			reqId,
			xClientIpAddress: reportedClientIp(req),
		});

		const { order, ...otherData } = result;
		if (!result?.response?.status) {
			await enrichLogWithOrder(order, res, req.body, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest('Failed to create direct payment intent', result.response);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound('Order not found for direct payment intent', result.response);
			} else if (result.statusCode === HttpStatus.NOT_ACCEPTABLE) {
				throw ApiError.notAcceptable('Duplicate Request', result.response);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway('UrbanLedger failed to process the payment', result.response);
			}
			throw ApiError.internal('Failed to create direct payment intent', result.response);
		}

		await enrichLogWithOrder(order, res, undefined, undefined, result.stepStatus);
		ApiResponse.success(res, result.response, 'Order created');
	} catch (error) {
		next(error);
	}
};

const generateHash = async (req, res, next) => {
	try {
		const midVal = req.headers.mid;
		const passwordVal = req.headers.password;

		let merchant = null;
		if (midVal) {
			merchant = await Merchant.findOne({ mid: midVal }, { hash_secret: 1, hash_payload: 1 }).lean();
		}

		if (!merchant || !merchant.hash_secret) {
			return next();
		}

		const keys = merchant.hash_payload.split('|').map((k) => k.trim());
		const body = req.body || {};

		const valueMap = {
			mid: midVal || '',
			password: passwordVal || '',
			secret_key: merchant.hash_secret,
		};

		const findValue = (key) => {
			const lk = key.toLowerCase();
			if (valueMap.hasOwnProperty(lk)) return valueMap[lk];
			const foundKey = Object.keys(body).find((bk) => bk.toLowerCase() === lk);
			return foundKey ? body[foundKey] : '';
		};

		const values = keys.map(findValue);
		const payload = values.join('|');
		const hash = generateHashFromPayload({ payload, secretKey: merchant.hash_secret });

		return ApiResponse.success(res, { hash }, 'Hash generated using merchant config');
	} catch (err) {
		next(err);
	}
};

const statusCheck = async (req, res, next) => {
	try {
		const reqId = req.query.reqId || req.requestId;
		const { identifier, verifySupplier } = req.body;

		const result = await checkPaymentStatus({
			identifier,
			verifySupplier,
			reqId,
			mid: req.headers.mid,
			merchantId: req.body.merchant.id,
			// Per-merchant skip of the per-transaction limit; strict true only (see statusCheckLimit.js).
			skipRateLimit: req.body.merchant?.skip_status_check_rate_limit === true,
			onLimitSkipped: (count) => recordLimitSkip(res, count),
		});

		const { order, ...otherData } = result;

		if (!result.success) {
			// Suppress Kibana req/res logs only from the 2nd exceeded call onwards.
			// The first exceeded call (count === limit + 1) still logs so it's visible in Kibana.
			if (
				result.stepStatus === StepStatus.STATUS_CHECK_LIMIT_EXCEEDED &&
				order.status_check_count > config.statusCheckLimit + 1 &&
				res.locals.__payflowLog
			) {
				res.locals.__payflowLog.skip = true;
			}
			await enrichLogWithOrder(order, res, req.body, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message, result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message, result.data);
			} else {
				throw ApiError.internal('An unexpected error occurred while checking payment status', result.data);
			}
		} else {
			await enrichLogWithOrder(order, res, undefined, undefined, result.stepStatus);
			const responseData = req.body.merchant?.mask_status_response ? maskSensitiveData(result.data) : result.data;
			return ApiResponse.success(res, responseData, 'Status Check successful');
		}
	} catch (error) {
		next(error);
	}
};

const seamlessPayment = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await createSeamlessPayment(req.body, req.params.orderId, reqId, req);

		const { order, ...otherData } = result;
		if (!result?.success) {
			await enrichLogWithOrder(
				order || { trans_id: req.params.orderId },
				res,
				{ body: req.body, orderId: req.params.orderId },
				otherData,
				result.stepStatus,
				logType.error
			);

			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest('Failed to create seamless payment intent', result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound('Order not found for seamless payment', result.data);
			} else if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal('Internal server error while creating seamless payment intent', result.data);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized('Unauthorized access to create seamless payment intent', result.data);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway('Bad gateway while creating seamless payment intent', result.data);
			}
			throw ApiError.internal('Failed to create seamless payment intent', result.data);
		}

		if (result.render_type && result.render_data) {
			return ApiResponse.render(res, result.render_data.view_name, result.render_data);
		}

		await enrichLogWithOrder(order, res, { body: req.body, orderId: req.params.orderId }, otherData, result.stepStatus);
		ApiResponse.success(res, result, 'Order created');
	} catch (error) {
		next(error);
	}
};

const seamlessPaymentRender = async (req, res, next) => {
	try {
		const orderId = req.params.id;
		const result = await seamlessPaymentRenderService(orderId);

		if (!result.success) {
			return ApiResponse.render(res, result.data.view_name, {
				errormsg: result.data.errormsg,
			});
		}

		return ApiResponse.render(res, result.data.view_name, {
			action_url: result.data.action_url,
			form_fields: result.data.form_fields,
			method: result.data.method,
			isCheckoutFlow: result.data.isCheckoutFlow,
		});
	} catch (error) {
		console.error('Error in seamlessPaymentRender:', error);
		return ApiResponse.render(res, 'error', {
			errormsg: 'An error occurred while loading the payment page. Please try again',
		});
	}
};

const getOffers = async (req, res, next) => {
	try {
		const order_id = req.body.order_id;
		const mid = req.headers.mid;
		const reqId = req.requestId;

		const result = await getOffersFromService(order_id, mid, req.body, reqId);

		const { order, ...otherData } = result;

		if (!result?.success) {
			await enrichLogWithOrder(
				order,
				res,
				{ body: req.body, orderId: order_id },
				otherData,
				result.stepStatus,
				logType.error
			);

			// Return response with status: false instead of throwing error
			return ApiResponse.success(res, { status: false, ...result.data }, result.message || 'Failed to retrieve offers');
		}

		await enrichLogWithOrder(order, res, { body: req.body, orderId: order_id }, otherData, result.stepStatus);
		ApiResponse.success(res, result.data, 'Offers retrieved successfully');
	} catch (error) {
		next(error);
	}
};

const validateOffers = async (req, res, next) => {
	try {
		const order_id = req.body.order_id;
		const mid = req.headers.mid;
		const reqId = req.requestId;

		const result = await validateOffer(order_id, mid, req.body, reqId);

		if (result.success) {
			return ApiResponse.success(res, result.data, 'Offers validated successfully');
		} else if (!result.success) {
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message, result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message, result.data);
			} else {
				throw ApiError.internal(result.message, result.data);
			}
		} else {
			throw ApiError.internal('An unexpected error occurred while validating offers', result.data);
		}
	} catch (error) {
		next(error);
	}
};

const transactionStatus = async (req, res, next) => {
	try {
		const identifier = req.body.identifier;
		if (!identifier) {
			throw ApiError.badRequest('Missing identifier');
		}
		const result = await transactionStatusService(identifier);

		if (!result.success) {
			if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message);
			}
			throw ApiError.internal(result.message);
		}
		return ApiResponse.success(res, result.data, 'Transaction status fetched', result.statusCode);
	} catch (error) {
		next(error);
	}
};

const walletsList = async (req, res, next) => {
	try {
		const result = await walletsListService();
		if (!result.success) {
			throw ApiError.internal(result.message || 'Failed to fetch wallets');
		}
		return ApiResponse.success(res, result.data, 'Wallets fetched successfully', result.statusCode);
	} catch (error) {
		next(error);
	}
};

const nbList = async (req, res, next) => {
	try {
		const result = await nbListService();
		if (!result.success) {
			throw ApiError.internal(result.message || 'Failed to fetch netbanking list');
		}
		return ApiResponse.success(res, result.data, 'Netbanking list fetched successfully', result.statusCode);
	} catch (error) {
		next(error);
	}
};

const processOrderQR = async (req, res, next) => {
	try {
		const result = await processOrderQRService(req);

		if (!result.success) {
			if (result.statusCode === HttpStatus.CONFLICT) {
				return ApiResponse.error(res, result.message, null, result.statusCode);
			}
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message);
			}
			if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal(result.message);
			}
			throw ApiError.internal(result.message);
		}

		return ApiResponse.success(res, result.data, result.message, result.statusCode);
	} catch (error) {
		next(error);
	}
};

const processOrder = async (req, res, next) => {
	try {
		const ip = extractIp(req);
		const reqId = req.requestId;

		const result = await processOrderService({
			body: req.body,
			ip,
			host: req.headers.host,
			reqId,
		});

		if (!result?.success) {
			await enrichLogWithOrder(result.order, res, req.body, result, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest('Failed to process order', result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound('Order not found for processing', result.data);
			} else if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal('Internal server error while processing order', result.data);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized('Unauthorized access to process order', result.data);
			} else if (result.statusCode === HttpStatus.CONFLICT) {
				throw ApiError.conflict('Duplicate request', result.data);
			} else if (result.statusCode === HttpStatus.NOT_ACCEPTABLE) {
				throw ApiError.notAcceptable('Duplicate request', result.data);
			}
			throw ApiError.internal('Failed to process order', result.data);
		}

		await enrichLogWithOrder(result.order, res, req.body, result, result.stepStatus);
		ApiResponse.success(res, result.data, 'Order processed successfully');
	} catch (error) {
		next(error);
	}
};

const paymentMailConfirmation = async (req, res, next) => {
	try {
		const data = await paymentMailConfirmationService(req.params.id, req.body);
		if (!data) {
			throw ApiError.internal('Failed to check payment mail');
		}
		return ApiResponse.success(res, data, 'Payment mail checked successfully', HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

const testPage = async (req, res, next) => {
	try {
		const result = await createTestPaymentIntent();
		if (result.error) {
			// Use ApiError and HttpStatus for error response
			throw ApiError.internal('Failed to create test payment intent', result.data);
		}
		if (result.ref_link) {
			return res.redirect(result.ref_link);
		}
		return ApiResponse.success(res, result, 'Test payment intent created');
	} catch (error) {
		next(error);
	}
};

const saveCardToken = async function (req, res, next) {
	try {
		let result = await saveToken(req);
		if (!result.status) {
			throw ApiError.internal('Failed to save card token', {
				status: false,
				message: result.message || 'Failed to save card token',
			});
		}
		let response;
		if (result.createPayment) {
			response = {
				createPayment: result.createPayment,
			};
		} else {
			response = {
				encRes: result.enc_resp,
			};
		}
		return ApiResponse.success(res, response);
	} catch (error) {
		next(error);
	}
};

const getToken = async function (req, res, next) {
	try {
		let result = await getCardToken(req);
		if (!result.status) {
			throw ApiError.internal('Failed to retrieve card token', {
				status: false,
				message: result.message || 'Failed to retrieve card token',
			});
		} else {
			return ApiResponse.success(res, {
				encRes: result.card_resp,
			});
		}
	} catch (error) {
		next(error);
	}
};

const getRsaEncryption = async function (req, res, next) {
	try {
		let result = await rsaEncryption(req);
		if (!result.status) {
			throw ApiError.internal('Failed to retrieve RSA encryption', {
				status: false,
				message: result.message || 'Failed to retrieve RSA encryption',
			});
		} else {
			return ApiResponse.success(res, {
				encrypted_data: result.encrypted_data,
			});
		}
	} catch (error) {
		next(error);
	}
};

const getRsaDecryption = async function (req, res, next) {
	try {
		let result = await rsaDecryption(req);
		if (!result.status) {
			throw ApiError.internal('Failed to retrieve RSA decryption', {
				status: false,
				message: result.message || 'Failed to retrieve RSA decryption',
			});
		} else {
			return ApiResponse.success(res, {
				decrypted_data: result.decrypted_data,
			});
		}
	} catch (error) {
		next(error);
	}
};

const intentSaveCard = async (req, res, next) => {
	try {
		let result = await saveCardIntent(req);
		if (!result.status) {
			throw ApiError.internal('Failed to save card intent', {
				status: false,
				message: result.message || 'Failed to save card intent',
			});
		}
		return ApiResponse.success(res, {
			status: true,
			redirection_url: result.redirection_url,
		});
	} catch (error) {
		next(error);
	}
};

const saveCardHtml = async (req, res, next) => {
	try {
		await saveCardWithHtml(req, res);
	} catch (error) {
		next(error);
	}
};

const cardBlock = async (req, res, next) => {
	try {
		let result = await blockCard(req);
		if (!result.status) {
			throw ApiError.internal('Failed to block card token', {
				status: false,
				message: result.message || 'Failed to block card token',
			});
		}
		return ApiResponse.success(res, {
			status: true,
			message: 'Card token blocked successfully',
		});
	} catch (error) {
		next(error);
	}
};

const qpayWebhook = async (req, res, next) => {
	try {
		const result = await qpayWebhookService(req.body);
		if (!result.success) {
			throw ApiError.badRequest(result.message);
		}
		return ApiResponse.success(res, null, result.message, HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

const retryIntents = async (req, res, next) => {
	try {
		const result = await retryIntentService(req.params.id);
		if (!result.success) {
			if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message);
			} else if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message);
			}
			throw ApiError.internal(result.message);
		}
		return ApiResponse.success(res, result.data, 'Retry intent created', HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

const getCustomerCardList = async (req, res, next) => {
	try {
		const result = await getCustomerCardListService(req.body);
		if (!result.success) {
			if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message);
			}
			throw ApiError.internal(result.message);
		}
		return ApiResponse.success(res, result.data, 'Customer card found', HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

const getBinList = async (req, res, next) => {
	try {
		const secrateKey = config.encryptionKey;
		const { encrypted_data } = req.body;
		const result = await getBinListService(encrypted_data, secrateKey);

		if (!result.success) {
			if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message);
			}
			throw ApiError.internal(result.message);
		}
		return ApiResponse.success(res, result.data, result.message || 'Bin details fetched', result.statusCode);
	} catch (error) {
		next(error);
	}
};

const acquirerAuthANDcapture = async (req, res, next) => {
	try {
		const result = await acquirerAuthAndCaptureService(req);

		if (!result.success) {
			if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message, result.data);
			} else if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message, result.data);
			} else {
				throw ApiError.internal(result.message, result.data);
			}
		}

		return ApiResponse.success(res, result.data, result.message, result.statusCode);
	} catch (error) {
		next(error);
	}
};

const verifyVPA = async (req, res, next) => {
	try {
		const secrateKey = config.encryptionKey;
		const { encrypted_data } = req.body;
		if (!encrypted_data) {
			throw ApiError.badRequest('Missing encrypted_data');
		}
		const result = await verifyVPAService(encrypted_data, secrateKey);
		return ApiResponse.success(res, result.data, 'VPA verified successfully', HttpStatus.OK);
	} catch (error) {
		if (error instanceof ApiError) {
			return ApiResponse.error(res, error.message, error.details, error.statusCode);
		}
		return next(ApiError.internal(error.message || 'Failed to verify VPA'));
	}
};

const refundPayment = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await refundOrderService(req.body, reqId);
		const { order, ...otherData } = result;
		if (!result?.success) {
			await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Refund failed', result.response);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized', result.response);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway', result.response);
			} else if (result.statusCode === HttpStatus.UNPROCESSABLE_ENTITY) {
				// The acquirer refused a well-formed request (declined refund, amount over
				// the remaining balance). A business outcome, not a server fault — matching
				// what refundOrderv1 already does.
				throw ApiError.unprocessableEntity(result.message || 'Refund failed at acquirer', result.response);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message || 'Order not found', result.response);
			} else if (result.statusCode === HttpStatus.NOT_ACCEPTABLE) {
				throw ApiError.notAcceptable(result.message || 'Refund not acceptable', result.response);
			} else {
				throw ApiError.internal(result.message || 'Refund failed', result.response);
			}
		}
		await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus);
		return ApiResponse.success(res, result.response, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const refundOrderv1 = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await refundOrderv1Service(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result?.success) {
			await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Refund failed', result.response);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized', result.response);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway', result.response);
			} else if (result.statusCode === HttpStatus.UNPROCESSABLE_ENTITY) {
				throw ApiError.unprocessableEntity(result.message || 'Refund amount exceeds actual amount', result.response);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message || 'Order not found', result.response);
			} else {
				throw ApiError.internal(result.message || 'Refund failed', result.response);
			}
		}
		await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus);
		return ApiResponse.success(res, result.response, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const refundOrderv12 = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await refundOrderv12Service(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result?.success) {
			await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Refund failed');
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized');
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway');
			} else if (result.statusCode === HttpStatus.UNPROCESSABLE_ENTITY) {
				throw ApiError.unprocessableEntity(result.message || 'Refund amount exceeds actual amount');
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message || 'Order not found');
			} else {
				throw ApiError.internal(result.message || 'Refund failed');
			}
		}
		await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus);
		return ApiResponse.success(res, result.data, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const refundOrderv11 = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await refundOrderv11Service(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result?.success) {
			enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Refund failed', result.response);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized', result.response);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway', result.response);
			} else if (result.statusCode === HttpStatus.UNPROCESSABLE_ENTITY) {
				throw ApiError.unprocessableEntity(result.message || 'Refund amount exceeds actual amount', result.response);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message || 'Order not found', result.response);
			} else {
				throw ApiError.internal(result.message || 'Refund failed', result.response);
			}
		}
		enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus);
		return ApiResponse.success(res, result.data, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};
const refundStatus = async (req, res, next) => {
	try {
		const result = await refundStatusService({
			...req.body,
			merchant: req.body.merchant,
		});

		const order = result.order || { mrt_refund_id: req.body.mrt_refund_id, merchant: req.body.merchant };
		const { ...otherData } = result;

		if (!result.success) {
			await enrichLogWithOrder(
				order,
				res,
				{ reqData: req.body },
				otherData,
				result.stepStatus || 'REFUND_STATUS_FETCH_FAILED',
				logType.error
			);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Invalid request', result.response);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message || 'Refund not found', result.response);
			} else {
				throw ApiError.internal(result.message || 'Error fetching refund status', result.response);
			}
		}

		await enrichLogWithOrder(
			order,
			res,
			{ reqData: req.body },
			otherData,
			result.stepStatus || 'REFUND_STATUS_FETCHED'
		);
		return ApiResponse.success(res, result.response, result.message, result.statusCode);
	} catch (err) {
		console.error('Error in refundStatus:', err);
		next(err);
	}
};

const paymentResultPage = async (req, res, next) => {
	try {
		const { status, message, orderId, transactionId, amount, currency, date, errorCode, reason } = req.query;

		// The card-verification amount arrives in minor units; both pages show it
		// as "<currency> <major>". Anything non-numeric is dropped rather than
		// rendered as NaN.
		const verificationAmount =
			amount !== undefined && amount !== '' && Number.isFinite(Number(amount))
				? (Number(amount) / 100).toFixed(2)
				: null;

		// Determine which page to render based on status
		if (status === 'success' || status === 'true') {
			// Render success page
			const orderData = {
				orderId: orderId || null,
				transactionId: transactionId || null,
				amount: verificationAmount,
				currency: currency || null,
				date: date || new Date().toLocaleString(),
			};

			return res.render('payment_success', {
				message: message || 'Your card has been successfully verified and is ready for use in future payments.',
				orderData: orderData,
			});
		} else {
			// Render failure page
			const errorData = {
				orderId: orderId || null,
				errorCode: errorCode || null,
				reason: reason || null,
				amount: verificationAmount,
				currency: currency || null,
				date: date || new Date().toLocaleString(),
			};

			return res.render('payment_failure', {
				message: message || 'We were unable to verify your card. Please try again or use a different payment method.',
				errorData: errorData,
			});
		}
	} catch (error) {
		console.error('Error in paymentResultPage:', error);
		next(error);
	}
};

const validateBin = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await validateBinService(req.body, req, reqId);

		// BIN validation failure is a valid business response, not an error
		// Always return success with the validation results
		return ApiResponse.success(res, result.data, result.message, HttpStatus.OK);
	} catch (error) {
		console.error('Error in validateBin:', error);
		next(error);
	}
};

const newValidateBin = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await newValidateBinService(req.body, req, reqId);
		return ApiResponse.success(res, result.data, result.message, HttpStatus.OK);
	} catch (error) {
		console.error('Error in newValidateBin:', error);
		next(error);
	}
};

const txnCancelledByUser = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await txnCancelledByUserService(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result.success) {
			await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message, result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message, result.data);
			} else {
				throw ApiError.internal('An unexpected error occurred while processing cancellation', result.data);
			}
		} else {
			await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus);
			return ApiResponse.success(res, result.data, 'Transaction cancelled successfully');
		}
	} catch (error) {
		next(error);
	}
};

const reconTxn = async (req, res, next) => {
	try {
		const result = await createReconTxn(req);
		// An unexpected internal error (e.g. DB connection failure) propagates as an error
		if (!result.success && result.status_code === HttpStatus.INTERNAL_SERVER_ERROR) {
			throw ApiError.internal(result.response.message, result.response);
		}
		// Partial success / all-failed responses are still returned as 200
		// with a breakdown of successful_transactions and failed_transactions
		return ApiResponse.success(res, result.response, 'Bulk recon transactions processed', HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

const redemptionDetails = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		let result = await redemptionDetailsService(req.body, req.headers.mid, reqId);
		if (!result.status) {
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message, result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message, result.data);
			} else {
				throw ApiError.internal(result.message, result.data);
			}
		}
		ApiResponse.success(res, result.data, 'Redemption details fetched successfully');
	} catch (error) {
		next(error);
	}
};

// POST /api/vac/card/get — Juspay VAC (Visa Alias Card) get card details
const getVacCardDetails = async (req, res, next) => {
	try {
		const { card_alias, card_alias_type, requestId } = req.body;
		if (!card_alias) {
			throw ApiError.badRequest('card_alias is required');
		}
		const result = await getVacCardDetailsService({
			card_details: {
				card_alias_type: card_alias_type || 'card_id',
				card_alias,
			},
			requestId: requestId || req.requestId,
		});
		if (!result.success) {
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message, result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message, result.data);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message, result.data);
			} else {
				throw ApiError.internal(result.message, result.data);
			}
		}
		return ApiResponse.success(res, result.data, 'Card details fetched successfully', HttpStatus.OK);
	} catch (error) {
		next(error);
	}
};

const getBalanceSession = async (req, res, next) => {
	try {
		const result = await getBalanceSessionService(req.body, req.headers.mid, req.requestId);
		if (!result.success) {
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message, result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message, result.data);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message, result.data);
			} else {
				throw ApiError.internal(result.message, result.data);
			}
		}
		return ApiResponse.success(res, result.data);
	} catch (error) {
		next(error);
	}
};

module.exports = {
	createIntent,
	createDirectIntent,
	statusCheck,
	seamlessPayment,
	getOffers,
	validateOffers,
	transactionStatus,
	walletsList,
	paymentMailConfirmation,
	nbList,
	getCustomerCardList,
	processOrderQR,
	processOrder,
	retryIntents,
	testPage,
	saveCardToken,
	getToken,
	getRsaEncryption,
	getRsaDecryption,
	intentSaveCard,
	saveCardHtml,
	cardBlock,
	qpayWebhook,
	getBinList,
	acquirerAuthANDcapture,
	verifyVPA,
	seamlessPaymentRender,
	refundPayment,
	refundOrderv1,
	refundOrderv12,
	refundOrderv11,
	refundStatus,
	paymentResultPage,
	validateBin,
	newValidateBin,
	txnCancelledByUser,
	reconTxn,
	redemptionDetails,
	getVacCardDetails,
	getBalanceSession,
	generateHash,
};
