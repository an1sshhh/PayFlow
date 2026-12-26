const mongoose = require('mongoose');

const Order = require('../../database/models/order.js');
const RefundModel = require('../../database/models/refundModel.js');
const status_codes = require('../../database/models/statusCode.js');
const XlsPoints = require('../../database/models/xlsPoints.js');
const { HttpStatus } = require('../../types/enums/httpStatusCode.js');

/**
 * Format a stored Date into "YYYY-MM-DD HH:MM:SS" in IST (Asia/Kolkata, UTC+5:30).
 * Converts the UTC date to Indian Standard Time before formatting.
 */
function formatReportTimestamp(date) {
	if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
		return null;
	}
	// IST offset is +5:30 = 330 minutes
	const IST_OFFSET_MS = 330 * 60 * 1000;
	const istDate = new Date(date.getTime() + IST_OFFSET_MS);

	const pad = (n) => String(n).padStart(2, '0');
	return (
		`${istDate.getUTCFullYear()}-${pad(istDate.getUTCMonth() + 1)}-${pad(istDate.getUTCDate())} ` +
		`${pad(istDate.getUTCHours())}:${pad(istDate.getUTCMinutes())}:${pad(istDate.getUTCSeconds())}`
	);
}

/** Convert a stored minor-unit amount (e.g. 10050) to a major-currency value (100.50). */
function toCurrency(minorUnits) {
	if (minorUnits === undefined || minorUnits === null) {
		return null;
	}
	return Math.round(Number(minorUnits)) / 100;
}

/** Project an xlsPoints document to the redemption_details response shape (null when absent). */
function buildRedemptionDetails(pointsDoc) {
	if (!pointsDoc) {
		return null;
	}
	return {
		points: pointsDoc.points ?? 0,
		used: pointsDoc.used ?? 0,
		ratio: pointsDoc.ratio ?? 0,
		IsRedeem: pointsDoc.IsRedeem ?? false,
		IsRedeemProcessing: pointsDoc.IsRedeemProcessing ?? false,
		IsCancel: pointsDoc.IsCancel ?? false,
		refId: pointsDoc.refId ?? '',
		entityid: pointsDoc.entityid ?? '',
		numberofpointsredeemed: pointsDoc.numberofpointsredeemed ?? 0,
		pointValue: pointsDoc.pointValue ?? 0,
		conversionType: pointsDoc.conversionType ?? '',
		isPointConversion: pointsDoc.isPointConversion ?? false,
		cancel_points: pointsDoc.cancel_points ?? 0,
		remaining_cancel_points: pointsDoc.remaining_cancel_points ?? null,
	};
}

/** Project a refund document to a refund_items entry (raw stored values). */
function buildRefundItem(refund) {
	return {
		_id: refund._id,
		trans_id: refund.trans_id ?? null,
		mid: refund.mid ?? null,
		amount: refund.amount ?? null,
		total_amount: refund.total_amount ?? null,
		remaining_amnt: refund.remaining_amnt ?? null,
		status: refund.status ?? null,
		currency: refund.currency ?? null,
		acq_refund_id: refund.acq_refund_id ?? null,
		mrt_refund_id: refund.mrt_refund_id ?? '',
		cancel_points: refund.cancel_points ?? 0,
		requestID: refund.requestID ?? '',
		remaining_cancel_points: refund.remaining_cancel_points ?? null,
		createdAt: formatReportTimestamp(refund.createdAt ? new Date(refund.createdAt) : null),
		updatedAt: formatReportTimestamp(refund.updatedAt ? new Date(refund.updatedAt) : null),
		__v: refund.__v ?? 0,
	};
}

/** True when the payment_type indicates points were used (POINTS or CASH + POINTS). */
function involvesPoints(paymentType) {
	return typeof paymentType === 'string' && paymentType.toLowerCase().includes('point');
}

/**
 * Resolve the display amount for an order: when points are involved (POINTS or
 * CASH + POINTS) show prev_amount; otherwise show amount, falling back to
 * prev_amount when amount is null. Returned in major currency units.
 */
function resolveOrderAmount(order) {
	if (!order) {
		return null;
	}
	let raw;
	if (involvesPoints(order.payment_type)) {
		raw = order.prev_amount;
	} else {
		raw = order.amount === null || order.amount === undefined ? order.prev_amount : order.amount;
	}
	return toCurrency(raw);
}

/** Order statuses that carry refund records (full or partial refund). */
const REFUNDED_ORDER_STATUSES = new Set(['refunded', 'partial_refunded']);

/** True when the order's status indicates it has been (fully or partially) refunded. */
function isRefundedOrder(order) {
	return typeof order.status === 'string' && REFUNDED_ORDER_STATUSES.has(order.status.trim().toLowerCase());
}

/** Append an `$in` array filter to a match stage when the filter has values. */
function applyArrayFilter(matchStage, field, values) {
	if (values && values.length > 0) {
		matchStage[field] = { $in: values };
	}
}

/** Escape regex metacharacters so a value is matched literally. */
function escapeRegex(value) {
	return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Build anchored, case-insensitive exact-match regexes for an array of values. */
function ciExactRegexes(values) {
	return values.map((value) => new RegExp(`^${escapeRegex(value)}$`, 'i'));
}

/**
 * Custom Report — sources the orders collection, scoped to the authenticated merchant.
 * Each entry mirrors the /api/intent/check/status response shape, minus the
 * customer_details / payment_details / refund_items / integration_response blocks.
 * @param {string} merchantId - authenticated merchant ObjectId (string)
 * @param {Date} fromDate
 * @param {Date} toDate
 * @param {{acq_id?: string[], txn_id?: string[], ref_id?: string[], status?: string[], payment_method_type?: string[]}} filters
 */
async function customReportService(merchantId, fromDate, toDate, filters) {
	try {
		const matchStage = {
			'merchant.id': new mongoose.Types.ObjectId(merchantId),
			createdAt: { $gte: fromDate, $lte: toDate },
		};
		applyArrayFilter(matchStage, 'acquirer_id', filters.acq_id);
		applyArrayFilter(matchStage, 'trans_id', filters.txn_id);
		applyArrayFilter(matchStage, 'merchant_order_token', filters.ref_id);

		// status / payment_method_type are matched case-insensitively because stored
		// values vary in case (e.g. 'CARD' vs 'card'). payment_method_type is matched
		// against both payment_type and payment_method — the two sources of the
		// response's payment_method_type field — so the filter aligns with what
		// clients see.
		if (filters.status && filters.status.length > 0) {
			matchStage.status = { $in: ciExactRegexes(filters.status) };
		}
		if (filters.payment_method_type && filters.payment_method_type.length > 0) {
			const regexes = ciExactRegexes(filters.payment_method_type);
			matchStage.$or = [{ payment_type: { $in: regexes } }, { payment_method: { $in: regexes } }];
		}

		const orders = await Order.aggregate([{ $match: matchStage }, { $sort: { createdAt: -1 } }]).allowDiskUse(true);

		// Resolve the status_codes doc per order the same way /intent/check/status does
		// (lookup by abbreviation). Batch-load distinct abbreviations to avoid N queries.
		const abbreviations = [...new Set(orders.map((order) => order.status).filter(Boolean))];
		const statusDocByAbbreviation = new Map();
		if (abbreviations.length > 0) {
			const statusDocs = await status_codes.find({ abbreviation: { $in: abbreviations } });
			for (const doc of statusDocs) {
				statusDocByAbbreviation.set(doc.abbreviation, doc);
			}
		}

		// Redemption details come from each order's xlsPoints record (as in
		// /intent/check/status). Batch-load by orderId to avoid N queries.
		const orderIds = orders.map((order) => order._id).filter(Boolean);
		const xlsPointsByOrderId = new Map();
		if (orderIds.length > 0) {
			const pointsDocs = await XlsPoints.find({ orderId: { $in: orderIds } }).lean();
			for (const doc of pointsDocs) {
				xlsPointsByOrderId.set(String(doc.orderId), doc);
			}
		}

		// refund_items are attached only to refunded orders (status REFUNDED /
		// PARTIAL_REFUNDED). Batch-load their refunds by trans_id in a single query
		// for the page, dropping the heavy raw_response / acquirer_status_code fields
		// as buildStatusResponse does.
		const refundTransIds = orders
			.filter(isRefundedOrder)
			.map((order) => order.trans_id)
			.filter((id) => id !== null && id !== undefined);
		const refundsByTxn = new Map();
		if (refundTransIds.length > 0) {
			const refunds = await RefundModel.find({ trans_id: { $in: refundTransIds } })
				.select('-raw_response -acquirer_status_code')
				.sort({ createdAt: -1 })
				.lean();
			for (const refund of refunds) {
				if (!refundsByTxn.has(refund.trans_id)) {
					refundsByTxn.set(refund.trans_id, []);
				}
				refundsByTxn.get(refund.trans_id).push(refund);
			}
		}

		// Build each entry to mirror the /api/intent/check/status shape (minus the
		// customer_details / payment_details / refund_items / integration_response
		// blocks). Built inline rather than via buildStatusResponse so we skip that
		// helper's per-order RefundModel query, whose result we would only discard.
		const data = orders.map((order) => {
			const statusDoc = statusDocByAbbreviation.get(order.status);

			// message resolution copied from buildStatusResponse (acquirer specials).
			let messageStat = order.supplier_message || order.message || statusDoc?.message || '';
			if (order.acquirer_type == 'netauthorize.nonseamless') {
				messageStat = order.supplier_message;
			}
			if (order.acquirer_type == 'RAZORPAY_NONSEAMLESS') {
				messageStat = statusDoc?.message;
			}

			// For fully points-funded orders (payment_method_type exactly "Points", not
			// "Points + CARD") no cash is charged, so amount is 0. Otherwise use the
			// stored amount, falling back to prev_amount when amount is absent.
			const isPointsOnly =
				typeof order.payment_type === 'string' && order.payment_type.trim().toLowerCase() === 'points';
			const rawAmount = isPointsOnly
				? 0
				: order.amount === null || order.amount === undefined
					? order.prev_amount
					: order.amount;

			const entry = {
				// amount / prev_amount as stored in the DB (no minor-unit divisor).
				amount: rawAmount ?? null,
				prev_amount: order.prev_amount ?? null,
				currency: order.curr_code,
				transactionId: order.trans_id,
				ref_id: order.merchant_order_token,
				status: statusDoc?.abbreviation || order.status,
				message: messageStat,
				payment_method_type: order.payment_type || order.payment_method || '',
			};

			// Redemption details + afterRedeemAmount, mirroring /intent/check/status.
			const xlsPointsData = xlsPointsByOrderId.get(String(order._id));
			if (xlsPointsData) {
				entry.redemption_details = {
					points: xlsPointsData.points ?? 0,
					used: xlsPointsData.used ?? 0,
					ratio: xlsPointsData.ratio ?? 0,
					IsRedeem: xlsPointsData.IsRedeem ?? false,
					IsRedeemProcessing: xlsPointsData.IsRedeemProcessing ?? false,
					IsCancel: xlsPointsData.IsCancel ?? false,
					refId: xlsPointsData.refId ?? '',
					entityid: xlsPointsData.entityid ?? '',
					numberofpointsredeemed: xlsPointsData.numberofpointsredeemed ?? 0,
					pointValue: xlsPointsData.pointValue ?? 0,
					conversionType: xlsPointsData.conversionType ?? '',
					isPointConversion: xlsPointsData.isPointConversion ?? false,
					cancel_points: xlsPointsData.cancel_points ?? 0,
					remaining_cancel_points: xlsPointsData.remaining_cancel_points ?? null,
				};

				if (xlsPointsData.IsRedeem) {
					// Raw (minor) units, consistent with amount / prev_amount above.
					// prev_amount is stored in minor units; pointValue is in major
					// units, so scale it up by 100 before subtracting.
					const prevAmount = Number(order.prev_amount);
					const pointValueMinor = Math.round(Number(entry.redemption_details.pointValue) * 100);
					const afterRedeemAmount = prevAmount - pointValueMinor;
					entry.afterRedeemAmount = afterRedeemAmount <= 0 ? 0 : afterRedeemAmount;
				}
			}

			// refund_items only for refunded orders (most-recent-first, as loaded).
			if (isRefundedOrder(order)) {
				entry.refund_items = (refundsByTxn.get(order.trans_id) || []).map(buildRefundItem);
			}

			return entry;
		});

		return { success: true, statusCode: HttpStatus.OK, message: 'Report generated successfully', data };
	} catch (error) {
		console.error('[customReportService] error:', error);
		return { success: false, statusCode: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Failed to generate report' };
	}
}

/**
 * Custom Refund Report — sources the refunds collection, scoped to the authenticated
 * merchant by mid, and grouped by original transaction. acq_id and ref_id live on the
 * originating order, so refunds are joined to orders by trans_id (filters applied
 * post-join) and to xlsPoints by orderId for the redemption_details block. Each entry
 * carries the order's redemption_details and a refund_items[] array of refund records.
 * @param {string} mid - authenticated merchant id (header mid)
 * @param {Date} fromDate
 * @param {Date} toDate
 * @param {{acq_id?: string[], txn_id?: string[], ref_id?: string[]}} filters
 */
async function customRefundReportService(mid, fromDate, toDate, filters) {
	try {
		const refundMatch = {
			mid,
			createdAt: { $gte: fromDate, $lte: toDate },
		};
		applyArrayFilter(refundMatch, 'trans_id', filters.txn_id);

		const pipeline = [
			{ $match: refundMatch },
			{ $sort: { createdAt: -1 } },
			{
				$lookup: {
					from: Order.collection.name,
					localField: 'trans_id',
					foreignField: 'trans_id',
					as: 'orderData',
				},
			},
			{ $unwind: { path: '$orderData', preserveNullAndEmptyArrays: true } },
		];

		// acq_id / ref_id filters reference the joined order document.
		const postJoinMatch = {};
		applyArrayFilter(postJoinMatch, 'orderData.acquirer_id', filters.acq_id);
		applyArrayFilter(postJoinMatch, 'orderData.merchant_order_token', filters.ref_id);
		if (Object.keys(postJoinMatch).length > 0) {
			pipeline.push({ $match: postJoinMatch });
		}

		// Redemption details come from the order's xlsPoints record.
		pipeline.push({
			$lookup: {
				from: XlsPoints.collection.name,
				localField: 'orderData._id',
				foreignField: 'orderId',
				as: 'pointsData',
			},
		});

		const refunds = await RefundModel.aggregate(pipeline).allowDiskUse(true);

		// Group refunds by original transaction (insertion order preserves the
		// most-recent-first sort from the pipeline).
		const byTransaction = new Map();
		for (const refund of refunds) {
			const txnId = refund.trans_id ?? null;
			const key = txnId ?? `__null__:${refund._id}`;
			if (!byTransaction.has(key)) {
				byTransaction.set(key, {
					txn_id: txnId,
					ref_id: refund.orderData?.merchant_order_token ?? null,
					acq_id: refund.orderData?.acquirer_id ?? null,
					payment_type: refund.orderData?.payment_type ?? null,
					// Order amount: prev_amount when points are involved, else amount.
					amount: resolveOrderAmount(refund.orderData),
					// Status of the original order (from the orders table).
					status: refund.orderData?.status ?? null,
					redemption_details: buildRedemptionDetails(refund.pointsData?.[0]),
					refund_items: [],
				});
			}
			byTransaction.get(key).refund_items.push(buildRefundItem(refund));
		}

		const data = Array.from(byTransaction.values());

		return { success: true, statusCode: HttpStatus.OK, message: 'Refund report generated successfully', data };
	} catch (error) {
		console.error('[customRefundReportService] error:', error);
		return {
			success: false,
			statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
			message: 'Failed to generate refund report',
		};
	}
}

module.exports = { customReportService, customRefundReportService };
