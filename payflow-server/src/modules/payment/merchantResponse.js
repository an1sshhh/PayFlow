const { sumMinor } = require('../../shared/utils/money.js');
const { PaymentMethod } = require('../../types/paymentMethods.js');
const { PaymentStatus } = require('../../types/paymentStatus.js');
const { RefundStatus } = require('../../types/refundStatus.js');

/**
 * The merchant API answers create payment, get payment and create refund with VePay's response
 * bodies (docs/CONTRACT.md 13.15): flat objects, not the { status, message, data, error } envelope
 * of the other endpoints. Pure mapping of stored Payment / Refund documents, no I/O.
 *
 * VePay's `amount` of a status check is in MAJOR units; every refund amount is in minor units.
 */

const OK = 200;

// VePay's names of the statuses it spells differently.
const VEPAY_STATUS = Object.freeze({
	[PaymentStatus.FAILED]: 'FAIL',
	[PaymentStatus.CANCELLED]: 'CANCEL',
	[PaymentStatus.PARTIALLY_REFUNDED]: 'PARTIAL_REFUNDED',
});
const VepayRefundStatus = Object.freeze({
	PENDING: 'REFUND_PENDING',
	FAILED: 'REFUND_FAILED',
	PARTIAL: 'PARTIAL_REFUNDED',
	FULL: 'REFUNDED',
});
const REFUND_MESSAGE = Object.freeze({
	[VepayRefundStatus.PENDING]: 'Refund is being processed and will be updated shortly',
	[VepayRefundStatus.FAILED]: 'Refund Failed',
	[VepayRefundStatus.PARTIAL]: 'Transaction has been partially refunded',
	[VepayRefundStatus.FULL]: 'Transaction has been refunded',
});

function maskEmail(email) {
	if (!email) return '';
	const [name, domain] = email.split('@');
	return `${name[0]}***${name.length > 1 ? name[name.length - 1] : ''}@${domain}`;
}

function maskPhone(phone) {
	if (!phone) return '';
	return '*'.repeat(Math.max(phone.length - 2, 0)) + phone.slice(-2);
}

function maskVpa(vpa) {
	if (!vpa) return '';
	const [name, handle] = vpa.split('@');
	const masked = name.length > 5 ? `${name.slice(0, 3)}****${name.slice(-2)}` : `${name[0] ?? ''}****`;
	return handle ? `${masked}@${handle}` : masked;
}

/** VePay's refund timestamp, DD/MM/YYYY HH:mm:ss, in UTC. */
function formatTimestamp(date) {
	const [day, time] = new Date(date).toISOString().split('T');
	return `${day.split('-').reverse().join('/')} ${time.slice(0, 8)}`;
}

function paymentDetails(payment) {
	const asked = payment.methodDetails ?? {};
	const paid = payment.paidMethod;
	const reference = { payment_reference_id: payment.gatewayRef ?? '' };
	switch (paid?.method ?? payment.method) {
		case PaymentMethod.CARD:
			return {
				type: 'CARD',
				card_details: {
					card_type: (paid?.cardNetwork ?? asked.cardNetwork ?? '').toUpperCase(),
					card_number: asked.cardLast4 ? `************${asked.cardLast4}` : '',
				},
				...reference,
			};
		case PaymentMethod.UPI:
			return { type: 'UPI', upi: { vpa: maskVpa(asked.upiVpa) }, ...reference };
		case PaymentMethod.NETBANKING:
			return { type: 'NETBANKING', bank_code: paid?.bankCode ?? asked.bankCode ?? '', ...reference };
		case PaymentMethod.WALLET:
			return { type: 'WL', provider: paid?.walletCode ?? asked.walletProvider ?? '', ...reference };
		default:
			return reference;
	}
}

/**
 * The refunds of one payment, oldest first, each with VePay's status and what was left to refund
 * after it.
 * @param {object} payment
 * @param {object[]} refunds every refund of the payment, in any order
 */
function refundPositions(payment, refunds) {
	const ordered = [...refunds].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
	const total = payment.amountCaptured;
	const done = [];
	return ordered.map((refund) => {
		if (refund.status === RefundStatus.PROCESSED) done.push(refund.amount);
		const remaining = total - sumMinor(done);
		let status = VepayRefundStatus.PENDING;
		if (refund.status === RefundStatus.FAILED) status = VepayRefundStatus.FAILED;
		if (refund.status === RefundStatus.PROCESSED) {
			status = remaining > 0 ? VepayRefundStatus.PARTIAL : VepayRefundStatus.FULL;
		}
		return { refund, status, remaining };
	});
}

/** VePay's intent response. A payment that failed at once has `status: false` and no `ref_link`. */
function intentResponse(payment) {
	const failed = payment.status === PaymentStatus.FAILED;
	const response = {
		status: !failed,
		data: payment._id,
		transaction_id: payment._id,
		message: failed ? payment.failure?.message || 'Payment failed' : 'Order created',
		status_code: OK,
	};
	if (payment.nextAction?.url) response.ref_link = payment.nextAction.url;
	return response;
}

/** VePay's status check response. */
function statusResponse(payment, refunds) {
	return {
		amount: Number(payment.amount) / 100,
		currency: payment.currency,
		transactionId: payment._id,
		orderId: payment.orderId ?? '',
		refund_items: refundPositions(payment, refunds).map(({ refund, status, remaining }) => ({
			_id: refund._id,
			trans_id: payment._id,
			mid: payment.merchantId,
			reason: refund.reason ?? '',
			amount: refund.amount,
			total_amount: payment.amount,
			remaining_amnt: remaining,
			status,
			currency: refund.currency,
			acq_refund_id: refund.gatewayRefundRef ?? '',
			mrt_refund_id: '',
			cancel_points: 0,
			remaining_cancel_points: null,
			createdAt: refund.createdAt,
			updatedAt: refund.updatedAt,
		})),
		customer_details: {
			email: maskEmail(payment.customer?.email),
			mobile: maskPhone(payment.customer?.phone),
		},
		payment_details: paymentDetails(payment),
		status: VEPAY_STATUS[payment.status] ?? payment.status,
		message: payment.supplierMessage || payment.statusMessage || payment.failure?.message || '',
		payment_method_type: (payment.paidMethod?.method ?? payment.method).toUpperCase(),
		tabSelection: '',
	};
}

/** VePay's refund response (without its `raw_response`: the acquirer's raw answer stays inside). */
function refundResponse(payment, refunds, refundId) {
	const { refund, status, remaining } = refundPositions(payment, refunds).find((row) => row.refund._id === refundId);
	const failed = status === VepayRefundStatus.FAILED;
	return {
		id: refund._id,
		status: !failed,
		status_code: status,
		acquirer_status_code: refund.acquirerCode ?? '',
		txn_detail: {
			txn_id: payment._id,
			refund_id: refund.gatewayRefundRef ?? '',
			mrt_refund_id: '',
			cancel_points: 0,
			remaining_cancel_points: null,
			txn_amount: payment.amount,
			tax_amount: null,
			amount: refund.amount,
			surcharge_amount: null,
			status,
			order_id: payment._id,
			net_amount: payment.amount,
			remaining_amnt: remaining > 0 ? remaining : '',
			gateway: refund.gatewayCode,
			error_message: failed ? (refund.failure?.message ?? '') : '',
			error_code: failed ? (refund.failure?.code ?? '') : '',
			currency: refund.currency,
			created: payment.createdAt,
		},
		refund_createdAt: formatTimestamp(refund.createdAt),
		message: REFUND_MESSAGE[status],
	};
}

module.exports = { intentResponse, statusResponse, refundResponse };
