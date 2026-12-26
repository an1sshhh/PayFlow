const axios = require('axios');

/**
 * Create a payout using Razorpay Payouts API.
 * Reference: https://razorpay.com/docs/api/x/payouts
 */

class RazorpaySeamlessClient {
	constructor(opts) { this.opts = opts || {}; }
	async payoutTransaction(order, merchant_info) { return payoutTransaction(order, merchant_info); }
	async payoutTransactionStatus(order, merchant_info) { return payoutTransactionStatus(order, merchant_info); }
	async createFundAccount(order, merchant_info) { return createFundAccount(order, merchant_info); }
	async fetchFundAccounts(order, merchant_info) { return fetchFundAccounts(order, merchant_info); }
	async fetchFundAccountById(order, merchant_info) { return fetchFundAccountById(order, merchant_info); }
}

async function payoutTransaction(order, merchant_info) {
	try {
		//console.log("Initiating Razorpay payout for order:", order);
		const credential = order.acquirer_info || {};
		const baseUrl = (credential.ORDER_URL && credential.ORDER_URL.endsWith('/')) ? credential.ORDER_URL : (credential.ORDER_URL ? credential.ORDER_URL + '/' : 'https://api.razorpay.com/v1/');

		// Basic auth credentials (try common key/secret field names)
		const auth = {
			username: credential.MID,
			password: credential.PASSWORD,
		};

		if (!auth.username || !auth.password) {
			return { status: 'FAILURE', message: 'Missing acquirer credentials' };
		}

		// Razorpay expects amount in paise (integer). `order.amount` should be paise.
		const amount = Number(order.amount) || 0;

		// Build payout payload for bank transfer
		const payload = {
			account_number: order.transfer_type.account_number || undefined,
			amount: amount,
			currency: 'INR',
			mode: (order.transfer_type && order.transfer_type.mode) || 'IMPS',
			purpose: 'payout',
			narration: order.purpose || `Payout ${order.trans_id}`,
			reference_id: order.trans_id || order.reference_id,
			queue_if_low_balance: true,
		};

		// Prefer `fund_account_id` (created via /v1/fund_accounts). If not present, build `fund_account` object.
		const fundAccountId = order.fund_account_id || (order.transfer_type && order.transfer_type.fund_account_id);
		if (fundAccountId) {
			payload.fund_account_id = fundAccountId;
		} else if (order.transfer_type && order.transfer_type.type === 'bank') {
			payload.fund_account = {
				account_type: 'bank_account',
				bank_account: {
					name: order.transfer_type.beneficiary_name || order.purpose || order.merchant?.name,
					ifsc: order.transfer_type.ifsc_code,
					account_number: order.transfer_type.account_number,
				},
			};
			if (order.phonenumber) payload.fund_account.contact = { contact: order.phonenumber };
		} else if (order.transfer_type && order.transfer_type.type === 'upi') {
			payload.fund_account = {
				account_type: 'vpa',
				vpa: {
					address: order.transfer_type.vpa || order.vpa,
				},
			};
		} else if (order.transfer_type && order.transfer_type.account_number) {
			// fallback: try to use provided account fields
			payload.fund_account = {
				account_type: 'bank_account',
				bank_account: {
					name: order.transfer_type.beneficiary_name || order.purpose || order.merchant?.name,
					ifsc: order.transfer_type.ifsc_code,
					account_number: order.transfer_type.account_number,
				},
			};
		}

		const url = `${baseUrl}payouts`;
		//console.log("Razorpay Payout Request URL:", url);
		//console.log("Razorpay Payout Request Payload:", payload);
		//console.log({ order_id: order._id, url, payload });

		// const resp = await axios.post(url, payload, {
		// 	auth,
		// 	timeout: 20000,
		// 	headers: { 'Content-Type': 'application/json' },
		// });

		// const data = resp.data;
		// //console.log({ order_id: order._id, title: 'Razorpay Payout Response', raw_data: data });

		// return {
		// 	result: 'success',
		// 	status: data.status || 'created',
		// 	pay_id: data.id || data.payout_id || null,
		// 	data,
		// };

		return {
			"id": "pout_00000000000001",
			"entity": "payout",
			"fund_account_id": "fa_00000000000001",
			"amount": 1000000,
			"currency": "INR",
			"notes": {
				"notes_key_1": "Tea, Earl Grey, Hot",
				"notes_key_2": "Tea, Earl Grey… decaf."
			},
			"fees": 0,
			"tax": 0,
			"status": "queued",
			"utr": null,
			"mode": "IMPS",
			"purpose": "refund",
			"reference_id": "Acme Transaction ID 12345",
			"narration": "Acme Corp Fund Transfer",
			"batch_id": null,
			"status_details": {
				"description": "Payout is queued as there is insufficient balance in your business account to process the payout",
				"source": "business",
				"reason": "low_balance"
			},
			"created_at": 1545383037
		};
	} catch (err) {
		//console.log({ order_id: order && order._id, title: 'Razorpay Payout Error', error: respErr || err.message });

		const errData = respErr ? respErr.data : null;
		return {
			result: 'failure',
			status: 'FAILURE',
			message: err.message || 'Payout error',
			error: errData,
		};
	}
};

/**
 * Fetch payout status by payout id or reference id using Razorpay Payouts API
 * Docs: https://razorpay.com/docs/api/x/payouts/fetch-with-id/
 */
async function payoutTransactionStatus(order, merchant_info) {
	try {
		const credential = order.acquirer_info || {};
		const baseUrl = (credential.ORDER_URL && credential.ORDER_URL.endsWith('/'))
			? credential.ORDER_URL
			: (credential.ORDER_URL ? credential.ORDER_URL + '/' : 'https://api.razorpay.com/v1/');

		const auth = {
			username: credential.MID || credential.KEY || credential.API_KEY || credential.key_id,
			password: credential.PASSWORD || credential.SECRET || credential.key_secret,
		};

		if (!auth.username || !auth.password) {
			return { status: 'FAILURE', message: 'Missing acquirer credentials' };
		}

		const payoutId = order.pay_id || order.payout_id || order.id || order.acquirer_response?.id;
		let respData = null;

		// if (payoutId) {
		// 	const url = `${baseUrl}payouts/${payoutId}`;
		// 	const resp = await axios.get(url, { auth, timeout: 15000 });
		// 	respData = resp.data;
		// } else if (order.reference_id) {
		// 	const url = `${baseUrl}payouts?reference_id=${encodeURIComponent(order.reference_id)}`;
		// 	const resp = await axios.get(url, { auth, timeout: 15000 });
		// 	// response may be { items: [...] } or array
		// 	if (Array.isArray(resp.data)) respData = resp.data[0];
		// 	else if (resp.data.items) respData = resp.data.items[0];
		// 	else respData = resp.data;
		// } else {
		// 	return { status: 'FAILURE', message: 'No payout identifier available' };
		// }

		// if (!respData) return { status: 'PENDING', message: 'No payout data found', data: null };

		// const status = respData.status || respData.state || 'PENDING';
		// const pay_id = respData.id || payoutId || null;
		// const message = respData.status_details?.description || respData.reason || '';

		// return { status, pay_id, message, data: respData };

		return {
			"id": "pout_00000000000001",
			"entity": "payout",
			"fund_account_id": "fa_00000000000001",
			"amount": 1000000,
			"currency": "INR",
			"notes": {
				"note_key": "Beam me up Scotty"
			},
			"fees": 590,
			"tax": 90,
			"status": "processed",
			"purpose": "payout",
			"utr": null,
			"mode": "NEFT",
			"reference_id": "Acme Transaction ID 12345",
			"narration": "Acme Corp Fund Transfer",
			"debit_account_number": "002281300012871",
			"batch_id": null,
			"status_details": {
				"description": "Payout is processed and the money has been credited into the beneficiaries account",
				"source": "beneficiary_bank",
				"reason": "payout_processed"
			},
			"created_at": 1545382870,
			"fee_type": "",
		}
	} catch (err) {
		const respErr = err && err.response ? err.response : null;
		if (respErr && respErr.status === 404) {
			return { status: '404', message: 'Payout not found', error: respErr.data };
		}
		return { status: 'ERROR', message: err.message || 'Payout status error', error: respErr ? respErr.data : null };
	}
};

/**
 * Create a fund account (bank/card/vpa) via Razorpay
 * Expects `order` to contain `acquirer_info` for credentials and `fund_account` payload
 */
async function createFundAccount(order, merchant_info) {
	try {
		const credential = order.acquirer_info || {};
		const baseUrl = (credential.ORDER_URL && credential.ORDER_URL.endsWith('/'))
			? credential.ORDER_URL
			: (credential.ORDER_URL ? credential.ORDER_URL + '/' : 'https://api.razorpay.com/v1/');
		const auth = {
			username: credential.MID || credential.KEY || credential.API_KEY || credential.key_id,
			password: credential.PASSWORD || credential.SECRET || credential.key_secret,
		};
		if (!auth.username || !auth.password) return { status: 'FAILURE', message: 'Missing acquirer credentials' };

		const payload = order.fund_account || order.body || {};
		const url = `${baseUrl}fund_accounts`;
		const resp = await axios.post(url, payload, { auth, timeout: 15000 });
		return resp.data;
	} catch (err) {
		const respErr = err && err.response ? err.response : null;
		return { status: 'ERROR', message: err.message, error: respErr ? respErr.data : null };
	}
};

/**
 * Fetch fund accounts. Accepts `order.query` or `order.params` with query params
 * Example queries: contact_id, account_number, fund_account_id, limit, skip
 */
async function fetchFundAccounts(order, merchant_info) {
	try {
		const credential = order.acquirer_info || {};
		const baseUrl = (credential.ORDER_URL && credential.ORDER_URL.endsWith('/'))
			? credential.ORDER_URL
			: (credential.ORDER_URL ? credential.ORDER_URL + '/' : 'https://api.razorpay.com/v1/');
		const auth = {
			username: credential.MID || credential.KEY || credential.API_KEY || credential.key_id,
			password: credential.PASSWORD || credential.SECRET || credential.key_secret,
		};
		if (!auth.username || !auth.password) return { status: 'FAILURE', message: 'Missing acquirer credentials' };

		const q = order.query || order.params || {};
		const qs = Object.keys(q)
			.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(q[k])}`)
			.join('&');
		const url = `${baseUrl}fund_accounts${qs ? '?' + qs : ''}`;
		const resp = await axios.get(url, { auth, timeout: 15000 });
		return resp.data;
	} catch (err) {
		const respErr = err && err.response ? err.response : null;
		return { status: 'ERROR', message: err.message, error: respErr ? respErr.data : null };
	}
};

/**
 * Fetch fund account by id
 */
async function fetchFundAccountById(order, merchant_info) {
	try {
		const credential = order.acquirer_info || {};
		const baseUrl = (credential.ORDER_URL && credential.ORDER_URL.endsWith('/'))
			? credential.ORDER_URL
			: (credential.ORDER_URL ? credential.ORDER_URL + '/' : 'https://api.razorpay.com/v1/');
		const auth = {
			username: credential.MID || credential.KEY || credential.API_KEY || credential.key_id,
			password: credential.PASSWORD || credential.SECRET || credential.key_secret,
		};
		if (!auth.username || !auth.password) return { status: 'FAILURE', message: 'Missing acquirer credentials' };

		const id = order.fund_account_id || order.params?.id || order.id;
		if (!id) return { status: 'FAILURE', message: 'fund_account id required' };
		const url = `${baseUrl}fund_accounts/${encodeURIComponent(id)}`;
		const resp = await axios.get(url, { auth, timeout: 15000 });
		return resp.data;
	} catch (err) {
		const respErr = err && err.response ? err.response : null;
		if (respErr && respErr.status === 404) return { status: '404', message: 'Fund account not found', error: respErr.data };
		return { status: 'ERROR', message: err.message, error: respErr ? respErr.data : null };
	}
};



module.exports.RazorpaySeamlessClient = RazorpaySeamlessClient;
