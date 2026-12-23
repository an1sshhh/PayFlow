const bins = require('./bins.js');
const service = require('./service.js');
const ApiError = require('../../core/ApiError.js');
const { ApiResponse } = require('../../core/ApiResponse.js');
const {
	validateBinRangeIdParam,
	validateCreateBinRange,
	validateCreatePaymentMethod,
	validateKindParam,
	validateListBinRanges,
	validateListPaymentMethods,
	validatePaymentMethodIdParam,
	validateUpdateBinRange,
	validateUpdatePaymentMethod,
} = require('../../schema/paymentMethod.js');
const { buildContext } = require('../../shared/utils/context.js');

/** @private validates `validator(source)` or throws 400 */
function validated(validator, ...args) {
	const validation = validator(...args);
	if (!validation.success) throw ApiError.validation(validation.message, validation.details);
	return validation.data;
}

/** @private runs a service call and answers with its result */
async function respond(res, resultPromise) {
	const result = await resultPromise;
	if (!result.success) throw ApiError.fromResult(result);
	return ApiResponse.fromResult(res, result);
}

/** @private validated `:kind` */
const kindOf = (req) => validated(validateKindParam, { kind: req.params.kind }).kind;
/** @private validated `:kind` + `:paymentMethodId` */
const masterParamsOf = (req) => validated(validatePaymentMethodIdParam, req.params);
/** @private validated `:binRangeId` */
const binRangeIdOf = (req) => validated(validateBinRangeIdParam, req.params).binRangeId;

/** GET /core/payment-methods/:kind */
const listPaymentMethods = async (req, res, next) => {
	try {
		const kind = kindOf(req);
		return await respond(res, service.listPaymentMethods(kind, validated(validateListPaymentMethods, req.query)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payment-methods/:kind/options */
const listPaymentMethodOptions = async (req, res, next) => {
	try {
		return await respond(res, service.listPaymentMethodOptions(kindOf(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payment-methods/:kind/:paymentMethodId */
const getPaymentMethod = async (req, res, next) => {
	try {
		const { kind, paymentMethodId } = masterParamsOf(req);
		return await respond(res, service.getPaymentMethod(kind, paymentMethodId));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/payment-methods/:kind */
const createPaymentMethod = async (req, res, next) => {
	try {
		const kind = kindOf(req);
		const input = validated(validateCreatePaymentMethod, kind, req.body);
		return await respond(res, service.createPaymentMethod(kind, input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/payment-methods/:kind/:paymentMethodId */
const updatePaymentMethod = async (req, res, next) => {
	try {
		const { kind, paymentMethodId } = masterParamsOf(req);
		const input = validated(validateUpdatePaymentMethod, kind, req.body);
		return await respond(res, service.updatePaymentMethod(kind, paymentMethodId, input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** PUT /core/payment-methods/:kind/:paymentMethodId/logo (multipart field "logo") */
const setPaymentMethodLogo = async (req, res, next) => {
	try {
		const { kind, paymentMethodId } = masterParamsOf(req);
		return await respond(res, service.setPaymentMethodLogo(kind, paymentMethodId, req.file, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payment-methods/:kind/:paymentMethodId/logo - the image bytes (not the JSON envelope). */
const getPaymentMethodLogo = async (req, res, next) => {
	try {
		const { kind, paymentMethodId } = masterParamsOf(req);
		const result = await service.getPaymentMethodLogo(kind, paymentMethodId);
		if (!result.success) throw ApiError.fromResult(result);

		const { contentType, size, data } = result.data;
		res.set({
			'Content-Type': contentType,
			'Content-Length': String(size),
			'Cache-Control': 'private, no-cache',
			'Content-Disposition': 'inline',
			'X-Content-Type-Options': 'nosniff',
		});
		return res.status(200).end(data);
	} catch (error) {
		return next(error);
	}
};

/** DELETE /core/payment-methods/:kind/:paymentMethodId/logo */
const removePaymentMethodLogo = async (req, res, next) => {
	try {
		const { kind, paymentMethodId } = masterParamsOf(req);
		return await respond(res, service.removePaymentMethodLogo(kind, paymentMethodId, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payment-methods/bins */
const listBinRanges = async (req, res, next) => {
	try {
		return await respond(res, bins.listBinRanges(validated(validateListBinRanges, req.query)));
	} catch (error) {
		return next(error);
	}
};

/** GET /core/payment-methods/bins/:binRangeId */
const getBinRange = async (req, res, next) => {
	try {
		return await respond(res, bins.getBinRange(binRangeIdOf(req)));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/payment-methods/bins */
const createBinRange = async (req, res, next) => {
	try {
		return await respond(res, bins.createBinRange(validated(validateCreateBinRange, req.body), buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** PATCH /core/payment-methods/bins/:binRangeId */
const updateBinRange = async (req, res, next) => {
	try {
		const binRangeId = binRangeIdOf(req);
		const input = validated(validateUpdateBinRange, req.body);
		return await respond(res, bins.updateBinRange(binRangeId, input, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** DELETE /core/payment-methods/bins/:binRangeId */
const deleteBinRange = async (req, res, next) => {
	try {
		return await respond(res, bins.deleteBinRange(binRangeIdOf(req), buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

/** POST /core/payment-methods/bins/upload (multipart field "file", CSV) */
const uploadBinRanges = async (req, res, next) => {
	try {
		return await respond(res, bins.uploadBinRanges(req.file, buildContext(req)));
	} catch (error) {
		return next(error);
	}
};

module.exports = {
	listPaymentMethods,
	listPaymentMethodOptions,
	getPaymentMethod,
	createPaymentMethod,
	updatePaymentMethod,
	setPaymentMethodLogo,
	getPaymentMethodLogo,
	removePaymentMethodLogo,
	listBinRanges,
	getBinRange,
	createBinRange,
	updateBinRange,
	deleteBinRange,
	uploadBinRanges,
};
