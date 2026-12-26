const crypto = require('crypto');

const { NexiNonSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');

jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn() }));
jest.mock('../../../../../config.js', () => ({ appUrl: 'https://merchant.example.com' }));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({ post: jest.fn(), get: jest.fn() }));
jest.mock('../../../../../shared/utils/common.js', () => ({
	convertRefundAmount: jest.fn((amt) => Math.round(amt * 100)),
}));

/** Classic XPay result MAC, recomputed independently of the client. */
function buildResultMac(p, secretKey) {
	return crypto
		.createHash('sha1')
		.update(
			`codTrans=${p.codTrans}esito=${p.esito}importo=${p.importo}divisa=${p.divisa}` +
				`data=${p.data}orario=${p.orario}codAut=${p.codAut}${secretKey}`,
			'utf8'
		)
		.digest('hex');
}

describe('NexiNonSeamlessClient', () => {
	let client;
	const reqId = 'REQ-NEXI-NSL';
	const credential = {
		ALIAS: 'ALIAS_WEB_00001',
		SECRET_KEY: 'esempiodicalcolo',
		TEST_MODE: 'true',
	};
	const order = {
		_id: 'OID-1',
		trans_id: 'TXN-1',
		curr_code: 'EUR',
		amount: 123.45,
		merchant_order_token: 'MORD-1',
		ord_title: 'Order title',
		desc: 'desc',
		billing_details: { name: 'John D', email: 'jd@example.com', phone: '9999999999' },
		callbackdata: {},
	};

	beforeEach(() => {
		client = new NexiNonSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('renders a POST_FORM to the hosted page with a valid request MAC', async () => {
			const res = await client.createOrder(reqId, order, null, credential);

			const importo = Math.round(order.amount * 100);
			const expectedMac = crypto
				.createHash('sha1')
				.update(`codTrans=${order.trans_id}divisa=EURimporto=${importo}${credential.SECRET_KEY}`, 'utf8')
				.digest('hex');

			expect(res.success).toBe(true);
			expect(res.render_type).toBe(viewTypes.RENDER);
			expect(res.render_data.type).toBe('POST_FORM');
			expect(res.render_data.method).toBe('POST');
			expect(res.render_data.action_url).toBe('https://xpaysandbox.nexigroup.com/ecomm/ecomm/DispatcherServlet');
			expect(res.render_data.form_fields).toEqual(
				expect.objectContaining({
					alias: credential.ALIAS,
					importo,
					divisa: 'EUR',
					codTrans: order.trans_id,
					url: 'https://merchant.example.com/core/payment/response/OID-1',
					url_back: 'https://merchant.example.com/core/payment/response/OID-1',
					mac: expectedMac,
				})
			);
			expect(res.render_data.form_fields.mac).not.toContain(credential.SECRET_KEY);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('sends the amount in minor units', async () => {
			const res = await client.createOrder(reqId, { ...order, amount: 10 }, null, credential);
			expect(res.render_data.form_fields.importo).toBe(1000);
		});

		it('fails with OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder(reqId, order, null, { ALIAS: '', SECRET_KEY: '' });

			expect(res.success).toBe(false);
			expect(res.render_data.view_name).toBe('error');
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: order._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'MISSING_CREDENTIALS',
						step: 'CREATE_ORDER',
					}),
				}
			);
			expect(axios.post).not.toHaveBeenCalled();
		});
	});

	describe('statusCheck', () => {
		const okCallback = {
			codTrans: 'TXN-1',
			esito: 'OK',
			importo: '12345',
			divisa: 'EUR',
			data: '20260708',
			orario: '120000',
			codAut: 'AUT01',
			codiceEsito: '0',
		};

		it('returns success on a MAC-valid OK callback and records codAut', async () => {
			const cb = { ...okCallback, mac: buildResultMac(okCallback, credential.SECRET_KEY) };
			const ord = { ...order, callbackdata: cb };

			const res = await client.statusCheck(reqId, ord, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('OK');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('AUT01');
			expect(res.data.failure_source).toBeUndefined();
			expect(res.data.failure_step).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: ord._id }, { acquirer_transaction_id: 'AUT01' });
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('classifies a MAC-valid KO callback as ACQUIRER with AUTHORIZATION step', async () => {
			const ko = {
				...okCallback,
				esito: 'KO',
				codAut: '',
				codiceEsito: '117',
				messaggio: 'Transazione negata dall’emittente',
			};
			const cb = { ...ko, mac: buildResultMac(ko, credential.SECRET_KEY) };

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('KO');
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('117');
			expect(res.data.failure_message).toBe('Transazione negata dall’emittente');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('classifies a 3DS authentication failure (codiceEsito 116) with 3DS step', async () => {
			const ko = {
				...okCallback,
				esito: 'KO',
				codAut: '',
				codiceEsito: '116',
				messaggio: 'Autenticazione 3DS fallita',
			};
			const cb = { ...ko, mac: buildResultMac(ko, credential.SECRET_KEY) };

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_code).toBe('116');
			expect(res.data.failure_step).toBe('3DS');
		});

		it('classifies ANNULLO as a USER cancellation', async () => {
			const annullo = { ...okCallback, esito: 'ANNULLO', codAut: '', codiceEsito: '' };
			const cb = { ...annullo, mac: buildResultMac(annullo, credential.SECRET_KEY) };

			const res = await client.statusCheck(reqId, { ...order, callbackdata: cb }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('USER');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END MAC_MISMATCH on a tampered callback MAC', async () => {
			const tampered = { ...okCallback, importo: '99999', mac: buildResultMac(okCallback, credential.SECRET_KEY) };

			const res = await client.statusCheck(reqId, { ...order, callbackdata: tampered }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('MAC_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MAC_MISMATCH');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
			expect(Order.updateOne).not.toHaveBeenCalled();
		});

		it('polls the order-status API when no callback params are present', async () => {
			axios.post.mockResolvedValueOnce({
				data: { esito: 'OK', report: [{ dettaglio: [{ stato: 'Autorizzato', codiceAutorizzazione: 'AUT02' }] }] },
			});

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Autorizzato');
			expect(res.data.payment_id).toBe('AUT02');
			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://xpaysandbox.nexigroup.com/ecomm/api/bo/situazioneOrdine');
			expect(body).toEqual(
				expect.objectContaining({
					apiKey: credential.ALIAS,
					codiceTransazione: order.trans_id,
					mac: expect.any(String),
				})
			);
		});

		it('returns OUR_END failure when the status poll throws', async () => {
			axios.post.mockRejectedValueOnce(new Error('Network Error'));

			const res = await client.statusCheck(reqId, { ...order, callbackdata: {} }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('ERROR');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('STATUS_CHECK_EXCEPTION');
		});
	});

	describe('refund', () => {
		it('posts a MAC-signed storno with the converted (minor-unit) amount on esito OK', async () => {
			convertRefundAmount.mockReturnValueOnce(5555);
			axios.post.mockResolvedValueOnce({ data: { esito: 'OK', idOperazione: 'OP-9' } });

			const res = await client.refund(reqId, order, credential, 55.55);

			const [url, body] = axios.post.mock.calls[0];
			expect(url).toBe('https://xpaysandbox.nexigroup.com/ecomm/api/bo/storna');
			expect(body).toEqual(
				expect.objectContaining({
					apiKey: credential.ALIAS,
					codiceTransazione: order.trans_id,
					importo: 5555,
					divisa: 'EUR',
					mac: expect.any(String),
				})
			);
			expect(res).toEqual({ success: true, status_code: 'OK', refundid: 'OP-9', raw_response: expect.any(Object) });
		});

		it('returns a normalized error on esito KO', async () => {
			axios.post.mockResolvedValueOnce({ data: { esito: 'KO', codiceEsito: '20', messaggio: 'Ordine inesistente' } });

			const res = await client.refund(reqId, order, credential, 10);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Ordine inesistente');
			expect(res.error_code).toBe('20');
		});
	});

	describe('webhook', () => {
		const notify = {
			codTrans: 'TXN-1',
			esito: 'OK',
			importo: '12345',
			divisa: 'EUR',
			data: '20260708',
			orario: '120000',
			codAut: 'AUT01',
		};

		it('verifies a valid notification MAC', async () => {
			const data = { ...notify, mac: buildResultMac(notify, credential.SECRET_KEY) };

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(true);
			expect(res.data.status_code).toBe('OK');
			expect(res.data.payment_ref).toBe('TXN-1');
			expect(res.data.payment_id).toBe('AUT01');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a tampered notification MAC as OUR_END', async () => {
			const res = await client.webhook(reqId, { ...notify, mac: 'deadbeef' }, credential);

			expect(res.verified).toBe(false);
			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MAC_MISMATCH');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});

		it('adds ACQUIRER failure_* fields with WEBHOOK step on a KO notification', async () => {
			const ko = { ...notify, esito: 'KO', codAut: '', codiceEsito: '117', messaggio: 'Transazione negata' };
			const data = { ...ko, mac: buildResultMac(ko, credential.SECRET_KEY) };

			const res = await client.webhook(reqId, data, credential);

			expect(res.verified).toBe(true);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('117');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
