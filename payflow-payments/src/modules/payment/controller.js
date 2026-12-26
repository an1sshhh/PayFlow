const path = require('path');

const PaymentService = require('./service.js');
const { viewTypes } = require('./types.js');
const config = require('../../config.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const OrderJourney = require('../../database/models/orderJourney.js');
const { logType } = require('../../shared/loggers/types.js');
const { enrichLogWithOrder } = require('../../shared/utils/index.js');
const { extraLogger } = require('../../shared/utils/logger.js');
const extraLoggerTypes = require('../../types/enums/extraLogger.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');

const capturePayment = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const { orderId } = req.params;
		const result = await PaymentService.captureOrder({ orderId, reqId, req });
		const { order, ...otherData } = result;

		if (result.success) {
			await enrichLogWithOrder(order, res, { orderId }, { ...otherData }, result.stepStatus);
			// Assuming result.render_data contains view_name and all data needed by the view
			if (result.render_type === viewTypes.RENDER) {
				//redirected to user

				await new OrderJourney({
					orderid: order?._id || orderId,
					title: 'Seamless Checkout Page Rendered',
					useragent: JSON.stringify(req.headers['user-agent']),
					ipaddress: req.socket.remoteAddress,
				}).save();
				// Render a view with the provided data
				return ApiResponse.render(
					res,
					result.render_data.view_name,
					result.render_data,
					result.message,
					result.statusCode
				);
			} else if (result.render_type === viewTypes.REDIRECT) {
				// Redirect to the provided URL
				await new OrderJourney({
					orderid: order?._id || orderId,
					title: 'User Redirected to Payment Page',
					useragent: JSON.stringify(req.headers['user-agent']),
					ipaddress: req.socket.remoteAddress,
				}).save();
				return ApiResponse.redirect(res, result.render_data.action_url, result.statusCode);
			} else {
				try {
					await new OrderJourney({
						orderid: order?._id || orderId,
						title: 'User Redirection to Payment Page Failed',
						useragent: JSON.stringify(req.headers['user-agent']),
						ipaddress: req.socket.remoteAddress,
						failure_reason: order?.failure_reason || null,
					}).save();
				} catch (journeyErr) {
					extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey (failure path)', {
						error: journeyErr?.message,
					});
				}
				throw ApiError.notFound('Invalid render type');
			}
		} else {
			await enrichLogWithOrder(
				order || { trans_id: orderId },
				res,
				{ orderId },
				{ ...otherData },
				result.stepStatus,
				logType.error
			);
			// Handle cases where the service itself returns an error (e.g., order not found, no acquirer succeeded)
			// These might already have a 'view' and 'data' structure for error pages.
			return ApiResponse.render(
				res,
				result.render_data.view_name,
				result.render_data,
				result.message || result.data.errormsg,
				result.statusCode
			);
		}
	} catch (err) {
		try {
			await new OrderJourney({
				orderid: order?._id || orderId,
				title: 'Core Capture Failed',
				useragent: JSON.stringify(req.headers['user-agent']),
				ipaddress: req.socket.remoteAddress,
				failure_reason: order?.failure_reason || null,
			}).save();
		} catch (journeyErr) {
			extraLogger(extraLoggerTypes.ERROR, 'capturePayment: failed to save order journey (failure path)', {
				error: journeyErr?.message,
			});
		}
		return next(err);
	}
};

const handlePaymentResponse = async (req, res, next) => {
	try {
		const { id: orderId } = req.params;
		const reqId = req.requestId;
		const isIframe = req.query.iframe === '1';
		const result = await PaymentService.processPaymentResponse(orderId, req, reqId);
		const { order, ...otherData } = result;
		if (result.type === 'timeout') {
			if (!order) {
				throw ApiError.notFound('Order not found.');
			}
			enrichLogWithOrder(order, res, { orderId }, { ...otherData }, result.stepStatus);
			return ApiResponse.success(res, { url: result.url });
		}
		if (!result?.type) {
			await enrichLogWithOrder(order, res, { orderId }, { ...otherData }, result.stepStatus, logType.error);
			// Edge case: Service did not return a valid response structure.
			throw ApiError.internal('Failed to process payment response due to an internal error.');
		}

		await enrichLogWithOrder(order, res, { orderId }, { ...otherData }, result.stepStatus);

		// When the response callback comes from inside a 3DS iframe (?iframe=1),
		// we cannot redirect the top window from here — the browser would redirect
		// inside the iframe. Instead, render url_redirect.ejs which checks
		// window.top !== window.self and breaks out of the iframe correctly.
		if (isIframe && (result.type === 'redirect' || result.type === 'url_redirect')) {
			return res.render('url_redirect', { url: result.url });
		}

		switch (result.type) {
			case 'redirect':
				return ApiResponse.redirect(res, result.url, result.statusCode);
			case 'json_success':
				return ApiResponse.success(res, result.data, result.message, result.statusCode);
			case 'render': // If service needed to render specific pages
				return ApiResponse.render(res, result.view, result.data, result.message, result.statusCode);
			case 'url_redirect':
				return ApiResponse.urlRender(res, result.url, result.statusCode);
			default:
				// Edge case: Service returned an unknown response type.

				throw ApiError.internal('Received an unknown response type while processing payment.');
		}
	} catch (err) {
		return next(err);
	}
};

const refundPayment = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await PaymentService.refundOrder(req.body, reqId);
		const { order, ...otherData } = result;
		if (!result?.success) {
			await enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Refund failed');
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized');
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway', {
					status: result.statusCode,
					message: result.message,
				});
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

const refundOrderv1 = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await PaymentService.refundOrderv1(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result?.success) {
			enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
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
		enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus);
		return ApiResponse.success(res, result.data, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const getBalanceSession = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const merchantMID = req.headers.mid;
		const result = await PaymentService.getBalanceSession(merchantMID, reqId);
		if (!result?.success) {
			// NOTE: Did not get order from service, so we cannot enrich log with order details.
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Failed to fetch balance');
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway');
			} else {
				throw ApiError.internal(result.message || 'Failed to fetch balance');
			}
		}
		return ApiResponse.success(res, { balance_detail: result.data.balance_detail }, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const authCapture = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await PaymentService.authCapture(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result?.success) {
			await enrichLogWithOrder(order, res, { reqData: req.body }, { ...otherData }, result.stepStatus, logType.error);

			if (result.statusCode === HttpStatus.NOT_FOUND) {
				// Otherwise throw appropriate error
				throw ApiError.notFound(result.message || 'Resource not found');
			} else if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Auth capture failed');
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway');
			} else {
				throw ApiError.internal(result.message || 'Auth capture failed');
			}
		}

		await enrichLogWithOrder(order, res, { reqData: req.body }, { ...otherData }, result.stepStatus);

		if (result.success) {
			return ApiResponse.success(res, { url: result.data.url }, result.message, result.statusCode);
		}
		if (result.url) {
			// Handle redirect to fail_url if available
			return ApiResponse.redirect(res, result.url, result.statusCode);
		}
	} catch (err) {
		return next(err);
	}
};

const charge = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await PaymentService.charge(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result?.success) {
			await enrichLogWithOrder(order, res, { reqData: req.body }, { ...otherData }, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound(result.message || 'Resource not found');
			} else if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Charge failed');
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway');
			} else {
				throw ApiError.internal(result.message || 'Charge failed');
			}
		}
		await enrichLogWithOrder(order, res, { reqData: req.body }, { ...otherData }, result.stepStatus);

		return ApiResponse.success(res, result.data, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const acquirerWebHook = async (req, res, next) => {
	try {
		const { type } = req.params;
		const reqId = req.requestId;
		// Acquirer clients need the headers and raw payload to verify signatures, not
		// just the parsed body; handleAcquirerWebHook folds these into the envelope it
		// hands the client.
		const result = await PaymentService.handleAcquirerWebHook(type, req.body, reqId, {
			headers: req.headers,
			rawBody: req.rawBody,
			query: req.query,
		});
		const { order: rawOrder, req_body, ...otherData } = result.data;
		// Mongoose documents do not spread their fields — convert to plain object
		// so enrichLogWithOrder can read merchant_order_token, trans_id, merchant, etc.
		const order = rawOrder?.toObject ? rawOrder.toObject() : rawOrder;
		if (!result?.success) {
			await enrichLogWithOrder(
				{ event: req.body.event, acqName: otherData.acqName, ...otherData },
				res,
				req.body,
				result,
				logType.error
			);

			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Failed to process webhook', result.data);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized(result.message || 'Unauthorized', result.data);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway', result.data);
			} else {
				throw ApiError.internal(result.message || 'Failed to process webhook', result.data);
			}
		}
		// req_body is the webhook envelope, which repeats the payload three times
		// (spread, `body`, `rawBody`); the _REQ log already records req.body.
		await enrichLogWithOrder(
			{ ...order, event: req.body.event, acqName: otherData.acqName, ...otherData },
			res,
			req.body,
			{ ...result, data: { order: rawOrder, ...otherData } }
		);

		return ApiResponse.success(res, otherData, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};
const seamlessPaymentProcess = async (req, res, next) => {
	try {
		const result = await PaymentService.seamlessPaymentProcessService(req.params.id, req.query);
		const { order, ...otherData } = result;

		if (!result?.success) {
			await enrichLogWithOrder(result.order, res, req.body, result, result.stepStatus, logType.error);
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest('Failed to process seamless payment', result.data);
			} else if (result.statusCode === HttpStatus.NOT_FOUND) {
				throw ApiError.notFound('Order not found for seamless payment', result.data);
			} else if (result.statusCode === HttpStatus.INTERNAL_SERVER_ERROR) {
				throw ApiError.internal('Internal server error while processing seamless payment', result.data);
			} else if (result.statusCode === HttpStatus.UNAUTHORIZED) {
				throw ApiError.unauthorized('Unauthorized access to process seamless payment', result.data);
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway('Bad gateway while processing seamless payment', result.data);
			}
			throw ApiError.internal('Failed to process seamless payment', result.data);
		}

		await enrichLogWithOrder(
			result.order,
			res,
			{ params: req.params.id, query: req.query },
			otherData,
			result.stepStatus
		);

		// Handle rendering response
		if (result.data?.render_type === viewTypes.RENDER) {
			if (result.data.view_name === 'process_nonseamless_form_worldline') {
				return res.render(result.data.view_name, {
					credential: result.data.credential,
					form_fields: result.data.form_fields,
					method: result.data.method,
					APIpath: result.data.APIpath,
				});
			}
			return ApiResponse.render(
				res,
				result.data.view_name,
				{ form_fields: result.data.form_fields },
				result.message,
				result.statusCode
			);
		}

		if (result.data?.render_type === viewTypes.REDIRECT) {
			if (result.data.view_name === 'TAP_BENIFITS' || result.data.view_name === 'REDIRECT') {
				return ApiResponse.redirect(res, result.data.action_url, result.statusCode);
			}
		}

		// Default JSON response
		ApiResponse.success(res, result.data, 'Seamless payment processed successfully');
	} catch (error) {
		next(error);
	}
};

const paymentResponse3DS = async (req, res, next) => {
	try {
		const { id: orderId } = req.params;
		const reqId = req.requestId;

		// Validate orderId parameter
		if (!orderId) {
			throw ApiError.badRequest('Order ID is required');
		}
		const result = await PaymentService.processPaymentResponse3DS(reqId, orderId, req.query, req.body);
		const { order, ...otherData } = result;

		if (!result?.type) {
			enrichLogWithOrder(order, res, { orderId, body: req.body }, { ...otherData }, result.stepStatus, logType.error);
			throw ApiError.internal('Failed to process 3DS payment response due to an internal error.');
		}

		await enrichLogWithOrder(order, res, { orderId, body: req.body }, { ...otherData }, result.stepStatus);

		switch (result.type) {
			case 'redirect':
				return ApiResponse.redirect(res, result.url, result.statusCode);
			case 'json_success':
				return ApiResponse.success(res, result.data, result.message, result.statusCode);
			case 'render':
				return ApiResponse.render(res, result.view, result.data, result.message, result.statusCode);
			case 'json':
				return res.json(result.data);
			default:
				throw ApiError.internal('Received an unknown response type while processing 3DS payment.');
		}
	} catch (err) {
		return next(err);
	}
};

const payPageLoaderPixle = async (req, res, next) => {
	try {
		const orderId = req.params.id;
		const userAgent = JSON.stringify(req.headers['user-agent']);
		const ipAddress = req.socket.remoteAddress;

		await PaymentService.payPageLoaderPixleService(orderId, userAgent, ipAddress);

		const pixelPath = config.appPath
			? config.appPath + '/public/img/pixel.png'
			: path.join(__dirname, '../../public/img/pixel.png');

		return res.sendFile(pixelPath);
	} catch (err) {
		return next(err);
	}
};

const paymentRetry = async (req, res, next) => {
	try {
		const { id: orderId } = req.params;

		// Validate orderId parameter
		if (!orderId) {
			throw ApiError.badRequest('Order ID is required');
		}

		const result = await PaymentService.processPaymentRetry(orderId);
		const { order, ...otherData } = result;

		if (!result?.type) {
			enrichLogWithOrder(order, res, { orderId }, { ...otherData }, result.stepStatus, logType.error);
			throw ApiError.internal('Failed to process payment retry due to an internal error.');
		}

		if (!result.success) {
			enrichLogWithOrder(order, res, { orderId }, { ...otherData }, result.stepStatus, logType.error);
			return ApiResponse.render(res, result.view, result.data, result.message, result.statusCode);
		}

		enrichLogWithOrder(order, res, { orderId }, { ...otherData }, result.stepStatus);

		if (result.type === 'render') {
			return ApiResponse.render(res, result.view, result.data, result.message, result.statusCode);
		} else {
			throw ApiError.internal('Received an unknown response type while processing payment retry.');
		}
	} catch (err) {
		return next(err);
	}
};

const showACSauth = async (req, res, next) => {
	try {
		const result = await PaymentService.showACSauth(req);

		if (!result?.success) {
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Invalid request');
			} else {
				throw ApiError.internal(result.message || 'Failed to show ACS auth');
			}
		}

		return res.render(result.data.view_name, result.data.view_data);
	} catch (err) {
		return next(err);
	}
};

const merchantDetails = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await PaymentService.getMerchantDetails(reqId);

		if (!result?.success) {
			if (result.statusCode === HttpStatus.BAD_REQUEST) {
				throw ApiError.badRequest(result.message || 'Failed to fetch merchant details');
			} else if (result.statusCode === HttpStatus.BAD_GATEWAY) {
				throw ApiError.badGateway(result.message || 'Bad Gateway');
			} else {
				throw ApiError.internal(result.message || 'Failed to fetch merchant details');
			}
		}

		return ApiResponse.render(res, result.render_data.view_name, result.render_data, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const refundOrderv12 = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await PaymentService.refundOrderv12(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result?.success) {
			enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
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
		enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus);
		return ApiResponse.success(res, result.data, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const refundOrderv11 = async (req, res, next) => {
	try {
		const reqId = req.requestId;
		const result = await PaymentService.refundOrderv11(req.body, reqId);
		const { order, ...otherData } = result;

		if (!result?.success) {
			enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus, logType.error);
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
		enrichLogWithOrder(order, res, { reqData: req.body }, otherData, result.stepStatus);
		return ApiResponse.success(res, result.data, result.message, result.statusCode);
	} catch (err) {
		return next(err);
	}
};

const processHostedPage = async (req, res, next) => {
	try {
		const result = await PaymentService.processHostedPageService(req);

		if (!result || result.status === false || result.state === false) {
			// Use ApiError and ApiResponse for error
			return ApiResponse.error(res, result.message || 'Invalid Request', result, HttpStatus.BAD_REQUEST);
		}
		return ApiResponse.success(res, result, result.message || 'Success', HttpStatus.OK);
	} catch (err) {
		if (err instanceof ApiError) {
			return ApiResponse.error(res, err.message, err.details, err.statusCode);
		}
		return next(err);
	}
};

const testPaymentResponse = async (req, res, next) => {
	try {
		const viewData = await PaymentService.testPaymentResponse(req.body);
		return res.render('core/staging_form', viewData);
	} catch (err) {
		return next(err);
	}
};

const submitStagingForm = async (req, res, next) => {
	try {
		const redirectUrl = await PaymentService.submitStagingFormService(req.body);
		res.writeHead(301, { Location: redirectUrl }).end();
	} catch (err) {
		return next(err);
	}
};

const SeamlessPaymentProcessQR = async (req, res, next) => {
	try {
		const order = await PaymentService.getSeamlessOrderById(req.params.id);
		if (order) {
			return res.render('core/qr_code', { resp: order });
		} else {
			// Not found: use ApiError and ApiResponse
			return ApiResponse.error(res, ApiError.notFound('Order not found'), req.requestId);
		}
	} catch (e) {
		console.error('Error:', e);
		return ApiResponse.error(res, ApiError.internal('Error fetching QR order'), req.requestId);
	}
};

const SeamlessPaymentProcessS2S = async (req, res, next) => {
	try {
		const { status, result } = await PaymentService.processSeamlessPaymentS2S(req.params.id);
		if (status === HttpStatus.OK && result.status) {
			return ApiResponse.success(res, result, result.message, status);
		} else {
			return ApiResponse.error(res, ApiError.internal(result.message), req.requestId);
		}
	} catch (err) {
		return ApiResponse.error(res, ApiError.internal('Error processing S2S payment'), req.requestId);
	}
};

const capturePayoutOrder = async (req, res, next) => {
	try {
		const result = await PaymentService.capturePayoutOrderService(req.params.id);

		if (!result.success) {
			if (result.view) {
				res.status(result.statusCode || 400);
				return res.render(result.view);
			}
			return ApiResponse.error(res, result.message, null, result.statusCode || 400);
		}

		if (result.redirect) {
			return ApiResponse.redirect(res, result.redirect, 302);
		}

		if (result.render) {
			return res.render(result.render.view, result.render.data);
		}

		return ApiResponse.success(res, {}, 'Success', 200);
	} catch (err) {
		return next(err);
	}
};

const paymentNotificationConfirmation = async (req, res, next) => {
	try {
		const data = req.body?.data;
		if (!data) {
			throw ApiError.badRequest('Missing data in request body');
		}
		const result = await PaymentService.paymentNotificationConfirmationService(data);
		if (result.found) {
			return ApiResponse.success(res, result.order, 'Order status updated', HttpStatus.OK);
		} else {
			return ApiResponse.success(res, null, 'No matching order found', HttpStatus.OK);
		}
	} catch (err) {
		if (err instanceof ApiError) {
			return ApiResponse.error(res, err.message, err.details, err.statusCode);
		}
		return next(err);
	}
};

const readBulkMessages = async (req, res, next) => {
	try {
		const result = await PaymentService.readBulkMessagesService(req.body);
		return ApiResponse.success(res, result, 'Bulk messages saved', HttpStatus.OK);
	} catch (err) {
		if (err instanceof ApiError) {
			return ApiResponse.error(res, err.message, err.details, err.statusCode);
		}
		return next(err);
	}
};

const processQuery = async (req, res, next) => {
	try {
		const { encrypted_data } = req.body;
		const result = await PaymentService.processQueryService(encrypted_data);
		return ApiResponse.success(res, result, 'Query Submit Successfully', HttpStatus.OK);
	} catch (err) {
		if (err instanceof ApiError) {
			return ApiResponse.error(res, err.message, err.details, err.statusCode);
		}
		return next(err);
	}
};

// const paymentRetry = async (req, res, next) => {
// 	try {
// 		const { id } = req.params;
// 		const result = await PaymentService.paymentRetryService(id);

// 		if (!result.status) {
// 			res.status(result.code || 400);
// 			return res.render(result.view);
// 		}
// 		return res.render(result.view, result.data);
// 	} catch (err) {
// 		console.error('Error in retry :', err);
// 		return res.render('core/order_not_found');
// 	}
// };

const updateRazorpayHeader = async (req, res, next) => {
	try {
		const result = await PaymentService.updateRazorpayHeader(req.body);
		if (result.success) {
			return ApiResponse.success(res, null, result.message, HttpStatus.OK);
		} else {
			throw ApiError.internal(result.message || 'Failed to update header');
		}
	} catch (error) {
		console.error('Error in update_razorpay_header:', error);
		if (error instanceof ApiError) {
			return ApiResponse.error(res, error.message, error.details, error.statusCode);
		}
		return next(error);
	}
};

const razorpayImage = async (req, res, next) => {
	try {
		const src = req.query.src;
		if (!src) {
			throw ApiError.badRequest('Missing src query parameter');
		}
		const result = await PaymentService.getRazorpayImage(src);
		if (!result.success) {
			return ApiResponse.error(res, result.message, null, result.statusCode || HttpStatus.BAD_REQUEST);
		}
		res.set('Content-Type', 'image/jpeg');
		return res.send(result.data);
	} catch (err) {
		if (err instanceof ApiError) {
			return ApiResponse.error(res, err.message, err.details, err.statusCode);
		}
		return next(err);
	}
};

const upiResponse = async (req, res, next) => {
	try {
		const result = await PaymentService.upiResponseService(req.params.id, req.query);
		if (result.success) {
			return ApiResponse.success(res, { url: result.url }, result.message, result.statusCode);
		} else if (result.statusCode === HttpStatus.NOT_FOUND) {
			return res.render('core/errorpage');
		} else {
			return ApiResponse.error(res, result.message, null, result.statusCode);
		}
	} catch (err) {
		if (err instanceof ApiError) {
			return ApiResponse.error(res, err.message, err.details, err.statusCode);
		}
		return next(err);
	}
};

const updatePasswordMerchant = async (req, res, next) => {
	try {
		const { merchant_id, password } = req.body;
		if (!merchant_id || !password) {
			throw ApiError.badRequest('merchant_id and password are required');
		}

		const result = await PaymentService.updateMerchantPasswordService(merchant_id, password);

		if (!result.success) {
			throw ApiError.notFound(result.message);
		}

		return ApiResponse.success(res, null, result.message, HttpStatus.OK);
	} catch (err) {
		if (err instanceof ApiError) {
			return ApiResponse.error(res, err.message, err.details, err.statusCode);
		}
		return next(err);
	}
};

const sessionExpired = async (req, res, next) => {
	try {
		const { id } = req.params;
		const result = await PaymentService.sessionExpiredService(id);

		if (!result.success) {
			throw ApiError.notFound(result.message);
		}

		return ApiResponse.success(res, null, result.message, HttpStatus.OK);
		// Or, if you want to render a view instead:
		// return res.render('core/session_expiry');
	} catch (err) {
		if (err instanceof ApiError) {
			return ApiResponse.error(res, err.message, err.details, err.statusCode);
		}
		return next(err);
	}
};

const renderQRCodePage = async (req, res, next) => {
	try {
		// Extract form data from the POST request
		const { action_url, _id, ...otherFields } = req.body;

		if (!action_url || !_id) {
			throw ApiError.badRequest('Missing required QR code data');
		}

		// Prepare data for the QR code template
		const qrData = {
			action_url,
			form_fields: {
				_id,
				...otherFields,
			},
		};

		// Render the QR code page
		return ApiResponse.render(res, 'o_qrcode', qrData);
	} catch (err) {
		return next(err);
	}
};

/**
 * HyperPay Copy & Pay – Create Apple Pay Checkout.
 * Creates a HyperPay checkoutId restricted to APPLEPAY brand.
 * The EJS page calls this via wpwlOptions.createCheckout so HyperPay's widget
 * owns the Apple Pay session — no S2S token processing on this server.
 */
const createHyperpayApplePayCheckout = async (req, res, next) => {
	const reqId = req.requestId;
	try {
		const { orderId } = req.body;
		await extraLogger(
			reqId,
			{ _id: orderId || 'MISSING', merchant: {}, amount: '', curr_code: '', status: '' },
			{ orderId, body: req.body },
			extraLoggerTypes.APPLEPAY_CHECKOUT
		);
		const result = await PaymentService.createHyperpayApplePayCheckoutService(reqId, orderId);
		await extraLogger(
			reqId,
			{ _id: orderId, merchant: {}, amount: '', curr_code: '', status: '' },
			{ checkoutId: result.checkoutId, widgetBaseUrl: result.widgetBaseUrl },
			`${extraLoggerTypes.APPLEPAY_CHECKOUT}_SUCCESS`
		);
		return ApiResponse.success(res, result, 'Checkout created', result.statusCode);
	} catch (err) {
		await extraLogger(
			reqId,
			{ _id: req.body?.orderId || 'MISSING', merchant: {}, amount: '', curr_code: '', status: '' },
			{ error: err.message, statusCode: err.statusCode, body: req.body },
			`${extraLoggerTypes.APPLEPAY_CHECKOUT}_ERROR`,
			logType.error
		);
		return next(err);
	}
};

module.exports = {
	createHyperpayApplePayCheckout,
	authCapture,
	capturePayment,
	handlePaymentResponse,
	refundPayment,
	getBalanceSession,
	charge,
	acquirerWebHook,
	renderQRCodePage,
	processHostedPage,
	testPaymentResponse,
	submitStagingForm,
	SeamlessPaymentProcessQR,
	SeamlessPaymentProcessS2S,
	capturePayoutOrder,
	paymentNotificationConfirmation,
	readBulkMessages,
	processQuery,
	paymentRetry,
	updateRazorpayHeader,
	razorpayImage,
	upiResponse,
	updatePasswordMerchant,
	sessionExpired,
	paymentResponse3DS,
	// paymentRetry,
	showACSauth,
	merchantDetails,
	seamlessPaymentProcess,
	payPageLoaderPixle,
	refundOrderv12,
	refundOrderv11,
	refundOrderv1,
};
