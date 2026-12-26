const crypto = require('crypto');

const axios = require('axios');
const moment = require('moment-timezone');
const mongoose = require('mongoose');
const NodeCache = require('node-cache');

const myCache = new NodeCache();
const timezone = 'Asia/Kolkata';
const secrateKey = 'myPassword';

const config = require('../../config.json');
const qr_code = require('../controllers/qrcode'); // original path
const order_dbo = require('../dbo/order_dbo');
const tataneu_order_dbo = require('../dbo/tataneu_order_dbo');
const integration_pipe = require('../integration/index');
const order_calculation = require('../integration/order_calculations');
const acquirers = require('../models/acquirer');
const coupon_txn = require('../models/coupon_txn');
const coupon = require('../models/coupons');
const customers_bank = require('../models/customer_banks');
const customerCard = require('../models/customer_card');
const customers = require('../models/customers');
const exchange_rates = require('../models/exchange_rates');
const merchant = require('../models/merchant');
const order_model = require('../models/order_model');
const restrictdomain = require('../models/restrictdomain');
const status_codes = require('../models/status_codes');
const Tataneu_order = require('../models/tataneu_order');
const tataneu_pre_orderdata = require('../models/tataneu_pre_orderdata');
const pre_order = require('../models/tataneu_pre_orderdata');
const payment_type_util = require('../utils/payment_type');
const tataneu_ordstatus = require('../utils/tataneu_orderstatus');

/* =========================================================
   PUBLIC SERVICES
   ========================================================= */

async function createOrderService(req) {
	const merchant_info = await merchant.findOne(
		{ mid: req.headers.mid },
		{
			is_surcharge_on: 1,
			surcharge_fixedfees: 1,
			surcharge_percentfees: 1,
			basecurrency: 1,
			settelement_currency: 1,
		}
	);

	// Domain block check
	const domain = new URL(req.body.success_url);
	const reqdomain = await restrictdomain.findOne({ value: { $regex: domain.hostname } }, { _id: 1 });
	if (reqdomain) return { status: false, message: 'Domain is blocked' };

	// base currency calc
	if (merchant_info.basecurrency && merchant_info.basecurrency !== req.body.curr_code.toUpperCase()) {
		const ex = await exchange_rates_details(merchant_info.basecurrency, req.body.curr_code);
		req.body.base_currency = ex.status ? req.body.amount * Number(ex.sell_rate) : req.body.amount;
	} else {
		req.body.base_currency = req.body.amount;
	}

	// platform currency calc
	if (config.currency?.code && config.currency.code !== req.body.curr_code.toUpperCase()) {
		const ex = await exchange_rates_details(config.currency.code, req.body.curr_code);
		req.body.platform_currency = ex.status ? req.body.amount * Number(ex.sell_rate) : req.body.amount;
	} else {
		req.body.platform_currency = req.body.amount;
	}

	if (merchant_info.is_surcharge_on === 'true') {
		req.body = await order_calculation.calculateMerchant_surcharge(req.body, merchant_info);
	}

	const order = await tataneu_order_dbo.create_order(req);
	return await tataneu_ordstatus.success(order);
}

async function processOrderService(req) { //NOSONAR
	const duplicate = await order_dbo.check_seamless_order(req.body.payment_token);
	if (duplicate) return { status: false, message: 'Duplicate request' };

	try {
		const order_detalis = await order_model.findById(req.body.payment_token, {
			curr_code: 1,
			amount: 1,
			merchant_order_token: 1,
			customer_email: 1,
			customer_mobile: 1,
			customer_first_name: 1,
			customer_last_name: 1,
			ord_title: 1,
			merchant: 1,
			trans_id: 1,
			status: 1,
			payment_type: 1,
			fail_url: 1,
			recurring: 1,
			recurring_date: 1,
			ipaddress: 1,
			success_url: 1,
		});
		if (!order_detalis) return { status: false, message: 'Invalid Request' };

		// authorization_id flow
		let card_checksum;
		if (req.body.authorization_id) {
			const customer_card_detail = await customerCard.findOne(
				{ checksum: req.body.payment_method_details.card_details.card_payment_token },
				{
					card_no: 1,
					expiry_year: 1,
					expiry_month: 1,
					name_on_card: 1,
					card_type: 1,
					customer_token: 1,
					card_token: 1,
				}
			);
			if (!customer_card_detail) return { status: false, message: 'invalid authorization id' };

			req.body = { payment_method_details: { type: 'CARD', card_details: {} } };

			let crd_no = crypto.AES.decrypt(customer_card_detail.card_no, 'myPassword');
			let exp_mnth = crypto.AES.decrypt(customer_card_detail.expiry_month, 'myPassword');
			let exp_yr = crypto.AES.decrypt(customer_card_detail.expiry_year, 'myPassword');
			let name_in_card = crypto.AES.decrypt(customer_card_detail.name_on_card, 'myPassword');

			req.body.payment_method_details.card_details.card_type = 'DC';
			req.body.payment_method_details.card_details.card_number = JSON.parse(crd_no.toString(crypto.enc.Utf8));
			req.body.payment_method_details.card_details.exp_date =
				JSON.parse(exp_mnth.toString(crypto.enc.Utf8)) + '/' + JSON.parse(exp_yr.toString(crypto.enc.Utf8));
			req.body.payment_method_details.card_details.card_cvv =
				req.body.payment_method_details.card_details.card_cvv || '';
			req.body.payment_method_details.card_details.card_holder_name = JSON.parse(
				name_in_card.toString(crypto.enc.Utf8)
			);
			req.body.payment_method_details.card_details.card_token = customer_card_detail.card_token || '';
			req.body.payment_method_details.card_details.customer_token = customer_card_detail.customer_token || '';

			await order_model.updateOne(
				{ _id: order_detalis._id },
				{ payment_method_details: req.body.payment_method_details }
			);
		}

		// decrypt PII

		order_detalis.customer_email =
			config.is_pii === 'Y' ? await decrypt(order_detalis.customer_email) : order_detalis.customer_email;
		order_detalis.customer_mobile =
			config.is_pii === 'Y' ? await decrypt(order_detalis.customer_mobile) : order_detalis.customer_mobile;

		const pay_type =
			req.body.payment_method_details.type === 'CARD'
				? req.body.payment_method_details.card_details.card_type
				: req.body.payment_method_details.type;

		order_detalis.payment_method_details = await encryptCard(req.body.payment_method_details);
		order_detalis.payment_type = payment_type_util.payment_type(pay_type);
		order_detalis.billing_details = req.body.billing_details;
		order_detalis.coupon_code = req.body.coupon_code;
		order_detalis.save_method = req.body.save_method;

		await order_model.updateOne(
			{ _id: req.body.payment_token },
			{
				status: 'PENDING',
				payment_method_details: req.body.payment_method_details,
				billing_details: req.body.billing_details,
				coupon_code: req.body.coupon_code,
			}
		);

		// coupon logic
		if (req.body.coupon_code) {
			const coupon_info = await coupon.findOne(
				{ code: req.body.coupon_code },
				{ code: 1, offer_desc: 1, amount_threshold: 1, count_threshold: 1 }
			);
			if (coupon_info) {
				const isCouponValid = await order_dbo.validateCoupon(coupon_info, order_detalis);
				if (isCouponValid.status) {
					if (order_detalis.amount / 100 > coupon_info.amount_threshold) {
						order_detalis.charge_amount = order_detalis.amount / 100 - coupon_info.amount_threshold;
					} else {
						order_detalis.charge_amount = order_detalis.amount / 100;
					}
					await new coupon_txn({
						order_id: order_detalis._id,
						coupon_id: coupon_info._id,
						utilize_amnt: order_detalis.charge_amount,
					}).save();
				}
			}
		}

		const merchant_info = await merchant.findOne(
			{ _id: order_detalis.merchant.id },
			{
				merchant_logo: 1,
				services: 1,
				name: 1,
				payment_logic: 1,
				acquirers: 1,
				rules: 1,
				is_random_customer: 1,
				is_qr_code: 1,
				velocityMappings: 1,
			}
		);

		order_detalis.amount = order_detalis.amount / 100;

		const customer_detail = await customers.findOne(
			{ email: order_detalis.customer_email, merchant: merchant_info._id },
			{ _id: 1, email: 1, phone: 1 }
		);

		order_detalis.payment_method_details = await decryptCard(order_detalis.payment_method_details);

		// Random customer?
		if (merchant_info.is_random_customer === 'true') {
			const [randomCust] = await customers_bank.aggregate([{ $sample: { size: 1 } }]);
			if (randomCust) {
				order_detalis.customer_email = randomCust.email || order_detalis.customer_email;
				order_detalis.customer_mobile = randomCust.phone || order_detalis.customer_mobile;
				order_detalis.customer_first_name = randomCust.first_name || order_detalis.customer_first_name;
				order_detalis.customer_last_name = randomCust.last_name || order_detalis.customer_last_name;
			}
		}

		const integration_response = await integration_pipe.createSeamless_order(order_detalis, merchant_info);
		if (!integration_response.status) {
			return { status: false, message: 'Invalid Request', redirection_url: order_detalis.fail_url };
		}

		integration_response.order_id = order_detalis._id;

		const seamless_order = await order_dbo.save_seamless_order(integration_response);

		// store card
		if (req.body.save_method || order_detalis.recurring) {
			card_checksum = await order_dbo.insert_card(order_detalis, customer_detail, merchant_info, integration_response);
			if (card_checksum.status && order_detalis.recurring) {
				await order_dbo.insert_recurring_order(order_detalis, customer_detail, card_checksum);
			}
		}

		const resp = {
			status: true,
			data: seamless_order._id,
			message: 'Proccesing Payment',
			status_code: 200,
			authorization_id: card_checksum?.customer_id || '',
			payment_link: config.location + '/core/process/payment/' + seamless_order._id,
			payment_s2s: config.location + '/core/process/payment_s2s/' + seamless_order._id,
		};

		order_dbo.saveJourny(req.body.payment_token, 'Procced to payment', req);

		return resp;
	} catch (e) {
		console.error('error in processOrder:', e);
		return { status: false, message: 'Invalid Request' };
	}
}

async function captureOrderService(req, res) { //NOSONAR
	try {
		const req_ip =
			req.headers['x-forwarded-for'] ||
			req.connection.remoteAddress ||
			req.socket.remoteAddress ||
			(req.connection.socket ? req.connection.socket.remoteAddress : null);

		const order = await order_model.findById(req.params.id, {
			curr_code: 1,
			amount: 1,
			merchant_order_token: 1,
			customer_email: 1,
			customer_mobile: 1,
			customer_first_name: 1,
			customer_last_name: 1,
			ord_title: 1,
			merchant: 1,
			trans_id: 1,
			status: 1,
			desc: 1,
			payment_type: 1,
			payment_method_details: 1,
			payment_service: 1,
			recurring: 1,
			pg_cancel_url: 1,
			fail_url: 1,
			utr_number: 1,
		});

		if (order.status !== 'CREATED' && config.env !== 'dev') {
			return { __type: 'render', view: 'core/session_expiry', locals: {} };
		}

		const merchant_info = await merchant.findOne(
			{ _id: order.merchant.id },
			{
				services: 1,
				name: 1,
				payment_logic: 1,
				acquirers: 1,
				rules: 1,
				is_qr_code: 1,
				qr_mapping_name: 1,
				qr_mapping_code: 1,
				template: 1,
				qr_mapping: 1,
				qr_code_round_robin: 1,
				is_random_customer: 1,
				velocityMappings: 1,
				is_bank_transfer: 1,
				bank_transfer_details: 1,
				min_bank_transfer_amt: 1,
				bank_transfer_round_robin: 1,
			}
		);

		const velocity_result = await validate_velocity(merchant_info, order);
		if (!velocity_result.status) {
			await order_model.updateOne(
				{ _id: mongoose.Types.ObjectId(req.params.id) },
				{ status: 'FAIL', message: velocity_result.message, supplier_message: velocity_result.message }
			);
			return {
				__type: 'render',
				view: 'core/acquirer_error',
				locals: { resp: { message: velocity_result.message, action_url: order.fail_url } },
			};
		}

		// decrypt
		if (order.mask_email) {
			order.customer_email = config.is_pii === 'Y' ? await decrypt(order.customer_email) : order.customer_email;
		}
		if (order.mask_mobile) {
			order.customer_mobile = config.is_pii === 'Y' ? await decrypt(order.customer_mobile) : order.customer_mobile;
		}

		const customer_info = await customers.findOne(
			{ email: order.customer_email, phone: order.customer_mobile, merchant: merchant_info._id },
			{ _id: 1, email: 1, phone: 1 }
		);
		let card_info = null;
		if (customer_info) {
			card_info = await customerCard.find({ customer_id: customer_info._id });
		}

		if (merchant_info.is_random_customer === 'true') {
			const [rand] = await customers_bank.aggregate([{ $sample: { size: 1 } }]);
			if (rand) {
				order.customer_email =
					rand.email || (config.is_pii === 'Y' ? await decrypt(order.customer_email) : order.customer_email);
				order.customer_mobile =
					rand.phone || (config.is_pii === 'Y' ? await decrypt(order.customer_mobile) : order.customer_mobile);
				order.customer_first_name = rand.first_name || order.customer_first_name;
				order.customer_last_name = rand.last_name || order.customer_last_name;
			}
		} else {
			order.customer_email = config.is_pii === 'Y' ? await decrypt(order.customer_email) : order.customer_email;
			order.customer_mobile = config.is_pii === 'Y' ? await decrypt(order.customer_mobile) : order.customer_mobile;
		}

		order.amount = order.amount / 100;

		const integration_response = await integration_pipe.create_order(order, merchant_info);

		await order_model.updateOne({ _id: mongoose.Types.ObjectId(req.params.id) }, { ipaddress: req_ip });

		if (!integration_response.integration.status) {
			return { __type: 'render', view: 'core/errorpage', locals: {} };
		}

		// Handle all types
		switch (integration_response.integration.type) {
			case 'POST_FORM':
				await order_model.updateOne(
					{ _id: mongoose.Types.ObjectId(req.params.id) },
					{ acquirer_info: integration_response.acquirer_credential }
				);
				return {
					__type: 'render',
					view: 'core/post_form',
					locals: { resp: integration_response.integration, order, merchant_info },
				};

			case 'REDIRECT':
				await order_model.updateOne(
					{ _id: mongoose.Types.ObjectId(req.params.id) },
					{ status: 'INPROGRESS', acquirer_info: integration_response.acquirer_credential }
				);
				return { __type: 'redirect', url: integration_response.integration.action_url };

			case 'QR_REDIRECT':
				await order_model.updateOne(
					{ _id: mongoose.Types.ObjectId(req.params.id) },
					{
						status: 'INPROGRESS',
						acquirer_info: integration_response.acquirer_credential,
						acquirer_type: 'QR_REDIRECT',
					}
				);
				return {
					__type: 'render',
					view: 'core/qr_code',
					locals: { resp: integration_response.integration, order, merchant_info },
				};

			case 'POST_FORM_MASTERCARD':
				await order_model.updateOne(
					{ _id: mongoose.Types.ObjectId(req.params.id) },
					{ status: 'INPROGRESS', acquirer_info: integration_response.acquirer_credential }
				);
				return {
					__type: 'render',
					view: 'core/process_seamless_form_mastercard',
					locals: { resp: integration_response.integration, order, merchant_info },
				};

			case 'POST_FORM_RAZORPAY':
				await order_model.updateOne(
					{ _id: mongoose.Types.ObjectId(req.params.id) },
					{
						status: 'INPROGRESS',
						acquirer_info: integration_response.acquirer_credential,
						acquirer_type: 'RAZORPAY_NONSEAMLESS',
					}
				);
				return {
					__type: 'render',
					view: 'core/process_nonseamless_form_razorpay',
					locals: { resp: integration_response.integration, order, merchant_info },
				};

			default: {
				// host form / QR / etc
				let inhouse_qr_result = null;
				let integration_qr_result = null;
				let merchant_service_object = await handelPaymentService(merchant_info, order);

				if (integration_response.acquirer.type === 'inhouseupi.seamless') {
					try {
						const intgrt = require('../integration/acquirer/' + integration_response.acquirer.type.replace('.', '/'));
						inhouse_qr_result = await intgrt.processTransaction( //NOSONAR
							order,
							merchant_info,
							integration_response.acquirer_credential
						);
					} catch (err) {
						console.log('inhouse_qr_result err:', err);
					}
				} else if (integration_response.integration.type === 'HOST_FORM_QR') {
					try {
						const intgrt = require('../integration/acquirer/' + integration_response.acquirer.type.replace('.', '/'));
						integration_qr_result = await intgrt.processTransaction( //NOSONAR
							order,
							merchant_info,
							integration_response.acquirer_credential
						);
						await order_model.updateOne(
							{ _id: mongoose.Types.ObjectId(req.params.id) },
							{
								status: 'INPROGRESS',
								acquirer_info: integration_response.acquirer_credential,
								acquirer_type: 'QR_REDIRECT',
							}
						);
					} catch (err) {
						console.error('Error:', err);
					}
				} else if (integration_response.integration.type === 'UPI_POST_FORM') {
					await order_model.updateOne(
						{ _id: mongoose.Types.ObjectId(req.params.id) },
						{
							status: 'INPROGRESS',
							acquirer_info: integration_response.acquirer_credential,
							acquirer_type: 'UPI_POST_FORM',
						}
					);
				}

				// QR round robin
				if (
					merchant_info.is_qr_code &&
					merchant_info.is_qr_code === true &&
					merchant_service_object.is_qr_code === true &&
					merchant_info.qr_mapping?.length
				) {
					let rr = merchant_info.qr_code_round_robin ?? 0;
					const active = merchant_info.qr_mapping.filter((qr) => qr.status !== false);
					const sorted = active.sort((a, b) => parseFloat(a.priority) - parseFloat(b.priority));
					if (rr === sorted.length - 1 || sorted.length === 1 || rr > sorted.length) rr = 0;
					else rr++;

					await merchant.updateOne({ _id: merchant_info._id }, { qr_code_round_robin: rr });
				}

				// Bank transfer round robin
				if (
					merchant_info.is_bank_transfer &&
					merchant_info.is_bank_transfer === true &&
					merchant_service_object.is_bank_transfer === true &&
					merchant_info.bank_transfer_details?.length
				) {
					let rr2 = merchant_info.bank_transfer_round_robin ?? 0;
					const active = merchant_info.bank_transfer_details.filter((b) => b.status !== false);
					const sorted = active.sort((a, b) => parseFloat(a.priority) - parseFloat(b.priority));
					if (rr2 === sorted.length - 1 || sorted.length === 1 || rr2 > sorted.length) rr2 = 0;
					else rr2++;

					await merchant.updateOne({ _id: merchant_info._id }, { bank_transfer_round_robin: rr2 });
				}

				// choose hostpage
				let hostpage_name = 'hostpage'; //NOSONAR
				if (merchant_info.template === 'Temp2') hostpage_name = 'hostpage_new'; //NOSONAR
				if (order.curr_code === 'POINTS') {
					hostpage_name = 'tataneu_otp'; //NOSONAR
				}

				const neu_points = await fetchCustomerDetails();
				const offers_list = await fetchOffers();
				offers_list.data?.forEach((o) => {
					const d = new Date(o.endon);
					o.endon = toShortFormat(d);
				});

				return {
					__type: 'render',
					view: 'core/tataneu_hostpage',
					locals: {
						order_id: order._id,
						used_points: 0,
						prev_orderid: '',
						total: Number(order.amount),
						total_payable: 0,
						neu_coins: 0,
						csrfToken: '',
						errorMsg: '',
						points: neu_points || 0,
						pageName: 'Checkout',
						converstionratio: 0.3,
						saved_card_list: card_info || [],
						offers_list: offers_list.data || [],
					},
				};
			}
		}
	} catch (e) {
		console.error('Error:', e);
	}
}

async function checkoutService(req, res) {
	const order_data = await order_model.findOne({ _id: req.body.order_id });

	let orderid;
	if (!req.body.is_apply_neupoints) {
		orderid = order_data.merchant_order_token;
	} else if (req.body.is_apply_neupoints === 'true') {
		orderid = `N-${order_data.merchant_order_token}`;
	} else {
		orderid = `C-${req.body.prev_orderid}`;
	}

	if (req.body.prev_orderid) {
		orderid = 'C-' + req.body.prev_orderid.substring(2);
	}

	const order1 = new pre_order({
		order_id: orderid,
		order_data: req.body,
		cart_data: '',
		pg_order_data: order_data,
	});
	await order1.save();

	if (req.body.is_apply_neupoints || orderid.startsWith('C-')) {
		await callIntentAPI(req, '', orderid, order_data, res);
	} else {
		await callCaptureAPI(req, res, req.body.order_id, orderid, '', order_data);
	}

	// The called functions will do redirect/render. Here just return nothing.
	return null;
}

async function checkoutOrderService(req, res) {
	try {
		const statusResp = await axios.post(
			`${config.location}/api/intent/check/status`,
			{ identifier: req.params.paymentid },
			{ headers: { 'Content-Type': 'application/json' } }
		);

		const resp = statusResp.data;

		const pre_orderdata = await pre_order.findOne({ order_id: req.params.paymentid });
		delete pre_orderdata.order_data.is_apply_neupoints;
		req.body = pre_orderdata.order_data;

		const paymentId_obj = {
			orderId: resp.orderId,
			cost: resp.amount,
			currency: resp.currency,
			pgTransactionId: resp.transactionId,
		};

		await Tataneu_order.updateOne({ 'paymentId_points.orderId': resp.orderId }, { paymentId_points: paymentId_obj });

		// example extra call (kept alive but optional)
		await axios.post(
			`${config.location}/api_new/payment/checkout`,
			{
				card_holder_name: 'Test',
				card_number: '4242 4242 4242 4242 ',
				exp_date: '11/29',
				card_cvv: '123',
				_csrf: '',
				neu_points: '33.60',
				total_amount: '8.40',
				is_apply_neupoints: 'true',
				PAYMENT_TYPE: 'CREDIT_CARD',
				total_amount2: '',
				coupon_offers2: '',
				coupon_code: '',
				order_id: '63edd28e703464d176b95541',
			},
			{ headers: { mid: config.mid, password: config.password, 'Content-Type': 'application/json' } }
		);

		// Nothing to render here in your current flow
		return { status: true };
	} catch (e) {
		console.log('checkout_if_error:', e);
		return { status: false };
	}
}

async function paymentConfirmationService(req, res) {
	try {
		const statusResp = await axios.post(
			`${config.location}/api/intent/check/status`,
			{ identifier: req.params.paymentid },
			{ headers: { 'Content-Type': 'application/json' } }
		);
		const resp = statusResp.data;

		if (resp.currency === 'NeuCoins' && resp.status === 'CAPTURED') {
			const pre_orderdata = await pre_order.findOne({ order_id: req.params.paymentid });
			delete pre_orderdata.order_data.is_apply_neupoints;
			req.body = pre_orderdata.order_data;

			return { __type: 'redirect', url: '/checkout' };
		} else {
			const pre_orderdata = await tataneu_pre_orderdata.findOne({ order_id: req.params.paymentid });

			const paymentId_obj = {
				orderId: resp.orderId,
				cost: resp.amount,
				currency: resp.currency,
				pgTransactionId: resp.transactionId,
			};

			let orderdata;
			if (resp.currency === 'NeuCoins') {
				await Tataneu_order.updateOne(
					{ 'paymentId_points.orderId': pre_orderdata.order_data.prev_orderid },
					{ paymentId_currency: paymentId_obj }
				);
				orderdata = await Tataneu_order.findOne({ //NOSONAR
					'paymentId_points.orderId': pre_orderdata.order_data.prev_orderid,
				});
			} else {
				await Tataneu_order.updateOne(
					{ 'paymentId_currency.orderId': req.params.paymentid },
					{ paymentId_currency: paymentId_obj }
				);

				if (pre_orderdata.order_data.prev_orderid) {
					orderdata = await Tataneu_order.findOne({ //NOSONAR
						'paymentId_points.orderId': pre_orderdata.order_data.prev_orderid,
					});
				} else {
					orderdata = await Tataneu_order.findOne({ //NOSONAR
						'paymentId_currency.orderId': req.params.paymentid,
					});
				}
			}

			return { __type: 'redirect', url: 'https://www.google.com/' };
		}
	} catch (e) {
		console.log('payment_confirmation_error:', e);
		return { __type: 'redirect', url: 'https://www.google.com/' };
	}
}

async function statusCheck1Service(req) {
	const order_data1 = [];
	try {
		const arr = [{ orderId: 'N-' + req.body.orderId }, { orderId: 'C-' + req.body.orderId }];
		for (const o of arr) {
			const r = await statusCheck(o);
			order_data1.push(r);
		}
	} catch (e) {
		console.log('Error in statusCheck1:', e);
	}
	return order_data1;
}

/* =========================================================
   INTERNAL HELPERS / UTILITIES
   ========================================================= */

async function statusCheck(reqObj) { //NOSONAR
	let intresp;
	try {
		let originalOrderId;
		let order = await tataneu_order_dbo.checkTxnStatus(reqObj);
		if (!order) return { status: 'NOT_FOUND', message: 'Transaction Not Found' };

		originalOrderId = order.merchant_order_token;
		const parentOrder = await tataneu_order_dbo.checkTxnStatusByParentId(order);
		if (parentOrder) order = parentOrder;

		let acquirer_statuses;
		if (reqObj.body && (reqObj.body.verifySupplier || reqObj.body.verifySupplier === true)) {
			const intgr_status = await integration_pipe.checkStatus(order, { req: reqObj });
			if (intgr_status) {
				intresp = intgr_status;
				acquirer_statuses = await acquirers.findOne({ _id: order.acquirer_id }, { status_mapping: 1, type: 1 });
				if (acquirer_statuses?.status_mapping) {
					const dbstatus = acquirer_statuses.status_mapping.filter((dt) => dt.aqcode == intgr_status.status_code);
					if (dbstatus.length > 0) {
						const dbstatus_codes = await status_codes.findOne({ code: dbstatus[0].code });
						if (dbstatus_codes) {
							order.status = dbstatus_codes.abbreviation;
							order.message = dbstatus_codes.message;
							order.supplier_message = intgr_status.message;
						}
					}
				}
			}
		}

		const status_order = await tataneu_order_dbo.checkMessage(order);
		const status_resp = await tataneu_ordstatus.statusCheck(order, status_order);

		if (intresp) status_resp.integration_response = intresp;
		if (order.additional_info) status_resp.additional_info = order.additional_info;

		const pg_type = acquirer_statuses ? acquirer_statuses.type.split('.')[1] : null;
		if ((pg_type && pg_type === 'nonseamless') || status_resp.payment_details === undefined) {
			status_resp.payment_details = { type: '' };
		}
		status_resp.orderId = originalOrderId;
		return status_resp;
	} catch (e) {
		console.log('Error in checkStatus:', e);
		return { status: 'NOT_FOUND', message: 'Transaction Not Found' };
	}
}

async function callIntentAPI(req, cart, orderid, order_data, res) { //NOSONAR
	let pre_orderdata;
	if (req.body.prev_orderid) {
		pre_orderdata = await pre_order.findOne({ order_id: req.body.prev_orderid });
	}

	let intent_amount = 0;
	if (req.body.is_apply_neupoints === 'true') {
		intent_amount = Number(req.body.neu_points) * 100;
	} else {
		if (req.body.prev_orderid) { //NOSONAR
			intent_amount = (req.body.total_amount1 ?? pre_orderdata?.order_data?.total_amount ?? 0) * 100;
		} else {
			intent_amount = (req.body.total_amount1 ? req.body.total_amount1 : order_data.amount) * 100;
		}
	}

	if (req.body.is_apply_neupoints && req.body.PAYMENT_TYPE === 'CREDIT_CARD') {
		req.body.PAYMENT_TYPE = 'POINTS';
	}

	const merchantdata = await merchant.findById(order_data.merchant.id, { mid: 1, password: 1 });

	try {
		const r = await axios.post(
			`${config.location}/api_new/payment/tataneu_intents`,
			{
				curr_code: req.body.is_apply_neupoints === 'true' ? 'NeuCoins' : 'INR',
				amount: Math.ceil(intent_amount),
				desc: cart?.title,
				merchant_order_token: orderid,
				customer_email: order_data.customer_email,
				customer_mobile: order_data.customer_mobile,
				customer_first_name: order_data.customer_first_name,
				customer_last_name: order_data.customer_first_name,
				success_url:
					req.body.is_apply_neupoints === 'true'
						? `${config.location}/api_new/payment/checkout/${orderid}`
						: `${config.location}/api_new/payment/payment-confirmation/${orderid}`,
				fail_url:
					req.body.is_apply_neupoints === 'true'
						? `${config.location}/api_new/payment/checkout/${orderid}`
						: `${config.location}/api_new/payment/payment-confirmation/${orderid}`,
				pg_cancel_url:
					req.body.is_apply_neupoints === 'true'
						? `${config.location}/api_new/payment/checkout/${orderid}`
						: `${config.location}/api_new/payment/payment-confirmation/${orderid}`,
				api_key: '62e14a18bbc3a04614c47a1f',
			},
			{
				headers: {
					mid: merchantdata.mid,
					password: merchantdata.password,
					'Content-Type': 'application/json',
				},
				timeout: 10000,
			}
		);

		const resp = r.data;
		if (resp.status && resp.ref_link) {
			await callCaptureAPI(req, res, resp.data, orderid, cart, order_data);
		} else {
			res.json(resp);
		}
	} catch (err) {
		console.error('callIntentAPI error:', err.message);
		res.json({ status: false, message: 'Intent call failed' });
	}
}

async function callCaptureAPI(req, res, order_id, orderid1, cart, order_data) {
	const request_data = {
		coupon_code: '',
		save_method: false,
		authorization_id: '',
		billing_details: {
			address: { city: '', country: '', line1: '', line2: '', postal_code: '', state: '' },
			email: order_data.customer_email,
			name: `${order_data.customer_first_name} ${order_data.customer_last_name}`,
			phone: order_data.customer_mobile,
		},
		payment_token: order_id,
	};

	switch (req.body.PAYMENT_TYPE) {
		case 'UPI':
			request_data.payment_method_details = { type: 'UPI', upi: { vpa: req.body.vpa } };
			break;
		case 'WL':
			request_data.payment_method_details = { type: 'WL', provider: req.body.provider || '' };
			break;
		case 'NB':
			request_data.payment_method_details = { type: 'NETBANKING', bank_code: req.body.bank_code || '' };
			break;
		case 'SAVED_CARD':
			request_data.authorization_id = req.user?.auth_id;
			request_data.payment_method_details = {
				type: 'CARD',
				card_details: {
					card_type: 'CC',
					card_cvv: req.body['savedcvv' + req.body.payment_token_radio],
					card_payment_token: req.body.payment_token_radio,
				},
			};
			break;
		case 'CREDIT_CARD':
			request_data.save_method = req.body.savedcard_cc === 'on';
			request_data.payment_method_details = {
				type: 'CARD',
				card_details: {
					card_type: 'CC',
					card_number: req.body.card_number.replace(/ /g, ''),
					exp_date: req.body.exp_date,
					card_cvv: req.body.card_cvv,
					card_holder_name: req.body.card_holder_name,
				},
			};
			break;
		case 'POINTS':
			request_data.payment_method_details = { type: 'NeuCoins', tataneu_otp: '214263' };
			break;
	}

	const merchantdata = await merchant.findById(order_data.merchant.id, { mid: 1, password: 1 });

	try {
		const capResp = await axios.post(`${config.location}/api_new/payment/tataneu_capture`, request_data, {
			headers: {
				mid: merchantdata.mid,
				password: merchantdata.password,
				'Content-Type': 'application/json',
			},
		});

		const resp = capResp.data;

		if (!resp.status) return res.status(410).json(resp);

		const payment_ids = orderid1;

		try {
			if (req.body.prev_orderid) {
				const orderdata = await Tataneu_order.findOne({ 'paymentId_points.orderId': req.body.prev_orderid });

				await Tataneu_order.updateOne(
					{ _id: orderdata._id },
					{
						paymentId_currency: { orderId: payment_ids },
						coupon_code: req.body.coupon_code || 'NA',
						coupon_price: req.body.coupon_offers2 || '0',
					}
				);
			} else if (req.body.PAYMENT_TYPE === 'POINTS') {
				const doc = new Tataneu_order({
					user: order_data._id,
					cart: {
						totalQty: cart?.totalQty,
						totalCost: order_data.amount,
						currencyCost: req.body.total_amount || order_data.amount,
						neuCoinsCost: req.body.neu_points || 0,
						items: cart?.items,
					},
					address: 'Mumbai',
					paymentId_points: { orderId: payment_ids },
					coupon_code: req.body.coupon_code || 'NA',
					coupon_price: req.body.coupon_offers2 || '0',
				});
				await doc.save();
			} else {
				const doc = new Tataneu_order({
					user: order_data._id,
					cart: {
						totalQty: cart?.totalQty || 0,
						totalCost: order_data.amount || 0,
						currencyCost: order_data.amount || 0,
						neuCoinsCost: 0,
						items: cart?.items || [],
					},
					address: 'Mumbai',
					paymentId_currency: { orderId: payment_ids },
					coupon_code: req.body.coupon_code || 'NA',
					coupon_price: req.body.coupon_offers2 || '0',
				});
				await doc.save();
			}

			return res.redirect(resp.payment_link);
		} catch (e) {
			console.log('callCaptureAPI save error:', e);
			return res.redirect(resp.payment_link);
		}
	} catch (err) {
		console.error('callCaptureAPI axios error:', err.message);
		return res.json({ status: false });
	}
}

/* ========= small helpers ========= */

async function exchange_rates_details(base_currency, target_currency) {
	try {
		let rates = myCache.get('exchange_rates_list');
		if (!rates) {
			rates = await exchange_rates.find({});
			myCache.set('exchange_rates_list', rates, 10000);
		}
		const row = rates.find((it) => it.base_currency === base_currency && it.target_currency === target_currency);
		return row ? { status: true, sell_rate: row.sell_rate } : { status: false };
	} catch (err) {
		console.log('--currency conversion error :', err);
		return { status: false };
	}
}

async function validate_velocity(merchant_info, order) {
	const conditions = JSON.parse(JSON.stringify(merchant_info)).velocityMappings;
	if (!conditions) return { status: true };

	const startDate = new Date(moment().tz(timezone).startOf('year'));
	const rules = await order_model.aggregate([
		{ $match: { 'merchant.id': order.merchant.id, createdAt: { $gte: startDate } } },
		{
			$facet: {
				day: [
					{ $match: { createdAt: { $gte: new Date(moment().tz(timezone).startOf('day').toISOString()) } } },
					{ $group: { _id: null, sum: { $sum: '$amount' }, count: { $sum: 1 } } },
				],
				weekly: [
					{ $match: { createdAt: { $gte: new Date(moment().tz(timezone).startOf('isoWeek').toISOString()) } } },
					{ $group: { _id: null, sum: { $sum: '$amount' }, count: { $sum: 1 } } },
				],
				monthly: [
					{ $match: { createdAt: { $gte: new Date(moment().tz(timezone).startOf('month').toISOString()) } } },
					{ $group: { _id: null, sum: { $sum: '$amount' }, count: { $sum: 1 } } },
				],
				quarter: [
					{ $match: { createdAt: { $gte: new Date(moment().tz(timezone).startOf('quarter').toISOString()) } } },
					{ $group: { _id: null, sum: { $sum: '$amount' }, count: { $sum: 1 } } },
				],
				half: [
					{
						$match: {
							createdAt: {
								$gte: new Date(moment().tz(timezone).startOf('month').subtract(5, 'month').toISOString()),
							},
						},
					},
					{ $group: { _id: null, sum: { $sum: '$amount' }, count: { $sum: 1 } } },
				],
				yearly: [
					{ $match: { createdAt: { $gte: new Date(moment().tz(timezone).startOf('year').toISOString()) } } },
					{ $group: { _id: null, sum: { $sum: '$amount' }, count: { $sum: 1 } } },
				],
			},
		},
	]);

	const check = (condAmt, condCnt, facet) => {
		if (!facet.length) return { ok: true };
		const count = facet[0].count;
		const amt = Number(facet[0].sum) / 100;
		if (condCnt && count > condCnt) return { ok: false, msg: 'transaction count limit reached' };
		if (condAmt && amt > condAmt) return { ok: false, msg: 'transaction amount limit reached' };
		return { ok: true };
	};

	const r = rules[0];

	let c;
	c = check(conditions.dailyLimitAmount, conditions.dailyLimitCount, r.day);
	if (!c.ok) return { status: false, message: 'Daily ' + c.msg };
	c = check(conditions.weeklyLimitAmount, conditions.weeklyLimitCount, r.weekly);
	if (!c.ok) return { status: false, message: 'Weekly ' + c.msg };
	c = check(conditions.monthlyLimitAmount, conditions.monthlyLimitCount, r.monthly);
	if (!c.ok) return { status: false, message: 'Monthly ' + c.msg };
	c = check(conditions.quarterlyLimitAmount, conditions.quarterlyLimitCount, r.quarter);
	if (!c.ok) return { status: false, message: 'Quarter ' + c.msg };
	c = check(conditions.halfYearlyLimitAmount, conditions.halfYearlyLimitCount, r.half);
	if (!c.ok) return { status: false, message: 'HalfYearly ' + c.msg };
	c = check(conditions.yearlyLimitAmount, conditions.yearlyLimitCount, r.yearly);
	if (!c.ok) return { status: false, message: 'Yearly ' + c.msg };

	return { status: true };
}

async function handelPaymentService(merchant_info, order) {
	const pm = {
		creditcards: 'CREDIT_CARD',
		debitcards: 'DEBIT_CARD',
		upis: 'UPI',
		banks: 'BANKS',
		wallets: 'WALLETS',
	};

	// one active acquirer? use its services
	const active_acquirer = merchant_info.acquirers.filter((a) => a.status === true);
	if (active_acquirer.length === 1) {
		const acq_data = await getAcquirerServices(active_acquirer[0]);
		merchant_info.services = acq_data.services;
		merchant_info.is_qr_code = false;
		merchant_info.is_bank_transfer = false;
	}

	if (order.payment_service?.length) {
		const clone = JSON.parse(JSON.stringify(merchant_info));
		Object.keys(clone.services).forEach((srv) => {
			clone.services[srv].selected = order.payment_service.includes(pm[srv]);
		});
		return clone;
	}
	return merchant_info;
}

async function fetchCustomerDetails() {
	try {
		const { data: custResp } = await axios.post(
			'https://dapi.tatadigital.com/api/v2/pos/fetchcustomer',
			{
				countryCode: '+91',
				mobileNumber: '9764836123',
				tcpNumber: null,
				customerHash: null,
				emailId: null,
			},
			{
				headers: {
					client_id: 'TRAVEL-CS-POS',
					Authorization: 'qW6v3Xk4Sc==',
					store_id: 'a004.11',
					'Content-Type': 'application/json',
				},
			}
		);

		const { data: loyaltyResp } = await axios.get(
			`https://dapi.tatadigital.com/api/v1/pos/${custResp.customerHash}/loyaltyDetails`,
			{
				headers: {
					client_id: 'TRAVEL-CS-POS',
					Authorization: 'qW6v3Xk4Sc==',
					store_id: 'a004.11',
				},
			}
		);

		if (loyaltyResp.groupLoyaltyProgramDetails && loyaltyResp.id !== '') {
			return loyaltyResp.groupLoyaltyProgramDetails[0].loyaltyPoints;
		}
		return 0;
	} catch (e) {
		console.log('fetchCustomerDetails error:', e.message);
		return 0;
	}
}

async function getAcquirerServices(active_acquirer) {
	return acquirers.findOne({ _id: mongoose.Types.ObjectId(active_acquirer.name) }, { services: 1 });
}

async function fetchOffers() {
	try {
		const { data } = await axios.post(
			`${config.location}/api/coupon/getcoupons?startfrom=2022-10-01&endon=2023-12-31`,
			{ authcode: '6316ce202a873b2022f643b2' },
			{ headers: { 'Content-Type': 'application/json' } }
		);
		return data;
	} catch (e) {
		console.log('Error_fetchOffers:', e.message);
		return { data: [] };
	}
}

async function encryptCard(card_data) {
	if (card_data.type === 'UPI') {
		const before_mask = card_data.upi.vpa;
		card_data.upi.vpa = await encrypt(card_data.upi.vpa);
		card_data.upi.mask_vpa = await maskEmail(before_mask);
	} else if (card_data.type === 'CARD') {
		card_data.card_details.mask_card_number = await maskPhone(card_data.card_details.card_number, '*', 4);
		card_data.card_details.card_number = await encrypt(card_data.card_details.card_number);
		card_data.card_details.exp_date = await encrypt(card_data.card_details.exp_date);
		card_data.card_details.card_cvv = await encrypt(card_data.card_details.card_cvv);
	}
	return card_data;
}

async function decryptCard(card_data) {
	if (card_data.type === 'UPI') {
		card_data.upi.vpa = await decrypt(card_data.upi.vpa);
	} else if (card_data.type === 'CARD') {
		card_data.card_details.card_number = await decrypt(card_data.card_details.card_number);
		card_data.card_details.exp_date = await decrypt(card_data.card_details.exp_date);
		card_data.card_details.card_cvv = await decrypt(card_data.card_details.card_cvv);
	}
	return card_data;
}

async function encrypt(text) {
	const encryptalgo = crypto.createCipher('aes192', secrateKey);
	let encrypted = encryptalgo.update(text, 'utf8', 'hex');
	encrypted += encryptalgo.final('hex');
	return encrypted;
}

async function decrypt(text) {
	const decryptalgo = crypto.createDecipher('aes192', secrateKey);
	let decrypted = decryptalgo.update(text, 'hex', 'utf8');
	decrypted += decryptalgo.final('utf8');
	return decrypted;
}

async function maskPhone(str, mask, n = 4) {
	return ('' + str).slice(0, -n).replace(/./g, mask) + ('' + str).slice(-n);
}

async function maskEmail(email) {
	const [user, domain] = email.split('@');
	return user[0] + '***@' + domain;
}

function toShortFormat(date) {
	const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
	return `${date.getDate()}-${monthNames[date.getMonth()]}-${date.getFullYear()}`;
}

/* =========================================================
   EXPORTS
   ========================================================= */
module.exports = {
	createOrderService,
	processOrderService,
	captureOrderService,
	checkoutService,
	checkoutOrderService,
	paymentConfirmationService,
	statusCheck1Service,
};
