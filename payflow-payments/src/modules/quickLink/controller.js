const {
	getQuickLinkService,
	submitQuickLinkService,
	confirmQuickLinkService,
	getUtrPendingOrderService,
} = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const { enrichLogWithOrder } = require('../../shared/utils/index.js');
const { StepStatus } = require('../../types/stepStatus.js');
const qrService = require('../qrcode/service');

const renderQrView = async (req, res, next) => {
	try {
		if (!req.query.pa) {
			throw ApiError.badRequest('Missing required parameter: pa');
		}

		const payload = await qrService.prepareQrView(req.query);
		return ApiResponse.render(res, 'core/qrview', payload);
	} catch (err) {
		return next(err);
	}
};

// Keep the same signature you used earlier
const generateQRCode = async (qr_name, qr_code, order) => {
	return qrService.generateQRCode(qr_name, qr_code, order);
};

const viewquicklink = async (req, res) => {
	const { id } = req.params;
	try {
		const result = await getQuickLinkService(id, req.requestId);

		if (!result.success) {
			await enrichLogWithOrder(
				result.order || { linkOrderId: id },
				res,
				{ linkId: id },
				result,
				result.stepStatus || StepStatus.QUICKLINK_VIEW_FAILED,
				'error'
			);
			return ApiResponse.render(res, 'dump/quicklinks/expire_link');
		}

		const link_data = result.data;
		if (link_data?.status) {
			await enrichLogWithOrder(link_data, res, { linkId: id }, { link_data }, StepStatus.QUICKLINK_VIEW);
			return ApiResponse.render(res, 'dump/quicklinks/view_form', { data: link_data });
		} else {
			await enrichLogWithOrder(
				link_data || { linkOrderId: id },
				res,
				{ linkId: id },
				{ link_data },
				StepStatus.QUICKLINK_VIEW_INVALID,
				'error'
			);
			return ApiResponse.render(res, 'dump/quicklinks/expire_link');
		}
	} catch (err) {
		await enrichLogWithOrder(
			{ linkOrderId: id },
			res,
			{ linkId: id },
			{ error: err.message },
			StepStatus.QUICKLINK_VIEW_ERROR,
			'error'
		);
		return ApiResponse.render(res, 'dump/quicklinks/expire_link');
	}
};

const submitquicklink = async (req, res) => {
	const { id } = req.params;
	try {
		const result = await submitQuickLinkService(id, req.body, req.requestId);

		if (!result.success) {
			await enrichLogWithOrder(
				result.order || { linkOrderId: id },
				res,
				{ linkId: id, body: req.body },
				result,
				result.stepStatus || StepStatus.QUICKLINK_SUBMIT_FAILED,
				'error'
			);
			return ApiResponse.render(res, 'dump/quicklinks/expire_link');
		}

		if (result.data?.redirect_url) {
			await enrichLogWithOrder(
				result.order || { linkOrderId: id },
				res,
				{ linkId: id, body: req.body },
				{ redirect_url: result.data.redirect_url },
				StepStatus.QUICKLINK_SUBMIT_SUCCESS
			);
			return ApiResponse.redirect(res, result.data.redirect_url);
		}

		await enrichLogWithOrder(
			result.order || { linkOrderId: id },
			res,
			{ linkId: id, body: req.body },
			result,
			StepStatus.QUICKLINK_SUBMIT_NO_REDIRECT,
			'error'
		);
		return ApiResponse.render(res, 'dump/quicklinks/expire_link');
	} catch (error) {
		await enrichLogWithOrder(
			{ linkOrderId: id },
			res,
			{ linkId: id, body: req.body },
			{ error: error.message },
			StepStatus.QUICKLINK_SUBMIT_ERROR,
			'error'
		);
		return ApiResponse.render(res, 'dump/quicklinks/expire_link');
	}
};

const confirmquicklink = async (req, res) => {
	const { id } = req.params;
	try {
		const result = await confirmQuickLinkService(id, req.requestId);

		if (!result.success) {
			await enrichLogWithOrder(
				result.order || { linkOrderId: id },
				res,
				{ linkOrderId: id },
				result,
				result.stepStatus || StepStatus.QUICKLINK_CONFIRM_FAILED,
				'error'
			);
			return ApiResponse.render(res, 'dump/quicklinks/expire_link');
		}

		const order = result.data.order_info;
		if (!order) {
			await enrichLogWithOrder(
				{ linkOrderId: id },
				res,
				{ linkOrderId: id },
				{ error: 'Order info not found' },
				StepStatus.QUICKLINK_CONFIRM_NO_ORDER,
				'error'
			);
			return ApiResponse.render(res, 'dump/quicklinks/expire_link');
		}

		await enrichLogWithOrder(
			order,
			res,
			{ linkOrderId: id },
			{ link_data: result.data.link_data },
			StepStatus.QUICKLINK_CONFIRM_VIEW
		);

		return ApiResponse.render(res, 'dump/quicklinks/confirm_link', {
			data: result.data.order_info,
			link_data: result.data.link_data || '',
		});
	} catch (error) {
		await enrichLogWithOrder(
			{ linkOrderId: id },
			res,
			{ linkOrderId: id },
			{ error: error.message },
			StepStatus.QUICKLINK_CONFIRM_ERROR,
			'error'
		);
		return ApiResponse.render(res, 'dump/quicklinks/expire_link');
	}
};

const utrpending = async (req, res) => {
	try {
		const { id } = req.params;
		const result = await getUtrPendingOrderService(id, req.requestId);

		if (!result.success) {
			return ApiResponse.render(res, 'dump/quicklinks/expire_link');
		}

		const link_data = result.data;
		if (!link_data?.status) {
			return ApiResponse.render(res, 'dump/quicklinks/expire_link');
		}

		await enrichLogWithOrder(
			link_data,
			res,
			{ orderId: id },
			{ orderStatus: link_data.status },
			StepStatus.QUICKLINK_UTR_PENDING_VIEW
		);

		return ApiResponse.render(res, 'dump/utr_pending', { data: link_data });
	} catch (err) {
		return ApiResponse.render(res, 'dump/quicklinks/expire_link');
	}
};

module.exports = {
	renderQrView,
	generateQRCode,
	viewquicklink,
	submitquicklink,
	confirmquicklink,
	utrpending,
};
