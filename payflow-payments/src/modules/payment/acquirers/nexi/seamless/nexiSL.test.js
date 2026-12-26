const crypto = require('crypto');

const { NexiSeamlessClient } = require('./index.js');
const Order = require('../../../../../database/models/order.js');
const axios = require('../../../../../shared/axios/axiosLogger.js');
const { convertRefundAmount } = require('../../../../../shared/utils/common.js');
const { viewTypes } = require('../../../types.js');
const { Steps } = require('../../acqNames.js');

jest.mock('../../../../../shared/axios/axiosLogger.js', () => ({
	post: jest.fn(),
	get: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({
	updateOne: jest.fn(),
}));
jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://merchant.example.com',
}));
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

describe('NexiSeamlessClient', () => {
	let client;

	const credential = {
		ALIAS: 'ALIAS_WEB_00001',
		SECRET_KEY: 'esempiodicalcolo',
		TEST_MODE: 'true',
	};

	const baseOrder = {
		_id: 'OID_1',
		trans_id: 'TXN_001',
		amount: 123.45,
		curr_code: 'EUR',
		customer_first_name: 'A',
		customer_last_name: 'B',
		customer_email: 'a@example.com',
		customer_mobile: '9999999999',
		desc: 'Test Pay',
		payment_method_details: {
			type: 'CARD',
			card_details: {
				card_number: '4242424242424242',
				exp_date: '12/30',
				card_cvv: '123',
				card_holder_name: 'A B',
			},
		},
	};

	beforeEach(() => {
		client = new NexiSeamlessClient();
		jest.clearAllMocks();
	});

	describe('createOrder', () => {
		it('rejects non-CARD payment types with an error render', async () => {
			const order = { ...baseOrder, payment_method_details: { type: 'UPI', upi_id: 'x@y' } };

			const res = await client.createOrder('REQ1', order, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(res.render_data.message).toMatch(/CARD only/);
			expect(axios.post).not.toHaveBeenCalled();
		});

		it('persists OUR_END failure_reason when credentials are missing', async () => {
			const res = await client.createOrder('REQ2', baseOrder, {}, { ALIAS: '', SECRET_KEY: '' });

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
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

		it('esito OK with a redirect url -> redirects to 3DS and saves temp_order_id', async () => {
			jest
				.spyOn(client, 'createPayment')
				.mockResolvedValueOnce({ esito: 'OK', idOperazione: 'OP-1', urlRedirect: 'https://acs.nexi/3ds' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ3', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { temp_order_id: 'OP-1' });
			expect(res).toEqual({
				status: true,
				type: viewTypes.POST_FORM,
				form: '',
				method: 'get',
				action_url: 'https://acs.nexi/3ds',
			});
		});

		it('esito OK without a redirect (frictionless) -> redirects to our response handler', async () => {
			jest
				.spyOn(client, 'createPayment')
				.mockResolvedValueOnce({ esito: 'OK', idOperazione: 'OP-2', codiceAutorizzazione: 'AUT1' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			const res = await client.createOrder('REQ4', baseOrder, {}, credential);

			expect(res.status).toBe(true);
			expect(res.action_url).toBe('https://merchant.example.com/core/payment/response/OID_1');
		});

		it('sends amount in minor units, scadenza as YYYYMM, and a valid MAC', async () => {
			const sp = jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ esito: 'OK', idOperazione: 'OP-3' });
			Order.updateOne.mockResolvedValueOnce({ acknowledged: true });

			await client.createOrder('REQ5', baseOrder, {}, credential);

			const payload = sp.mock.calls[0][0];
			expect(payload.importo).toBe(Math.round(baseOrder.amount * 100));
			expect(payload.divisa).toBe('EUR');
			expect(payload.scadenza).toBe('203012');
			expect(payload.urlRisposta).toBe('https://merchant.example.com/core/payment/response/OID_1');

			const expectedMac = crypto
				.createHash('sha1')
				.update(
					`apiKey=${credential.ALIAS}codiceTransazione=${payload.codiceTransazione}importo=${payload.importo}` +
						`divisa=${payload.divisa}pan=${payload.pan}scadenza=${payload.scadenza}cvv=${payload.cvv}` +
						`timeStamp=${payload.timeStamp}${credential.SECRET_KEY}`,
					'utf8'
				)
				.digest('hex');
			expect(payload.mac).toBe(expectedMac);
		});

		it('persists ACQUIRER failure_reason on a synchronous decline', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				esito: 'KO',
				codiceEsito: '117',
				messaggio: 'Transazione negata dall’emittente',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ6', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(res.type).toBe(viewTypes.RENDER);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '117',
						message: 'Transazione negata dall’emittente',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists ACQUIRER failure_reason with 3DS step on an authentication failure (codiceEsito 116)', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({
				esito: 'KO',
				codiceEsito: '116',
				messaggio: 'Autenticazione 3DS fallita',
			});
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ7', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'ACQUIRER',
						code: '116',
						step: '3DS',
					}),
				}
			);
		});

		it('persists USER failure_reason on an ANNULLO response', async () => {
			jest.spyOn(client, 'createPayment').mockResolvedValueOnce({ esito: 'ANNULLO' });
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			await client.createOrder('REQ8', baseOrder, {}, credential);

			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'USER',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});

		it('persists OUR_END failure_reason when the S2S call throws', async () => {
			jest.spyOn(client, 'createPayment').mockRejectedValueOnce(new Error('Network Error'));
			Order.updateOne.mockResolvedValue({ acknowledged: true });

			const res = await client.createOrder('REQ9', baseOrder, {}, credential);

			expect(res.status).toBe(false);
			expect(Order.updateOne).toHaveBeenCalledWith(
				{ _id: baseOrder._id },
				{
					failure_reason: expect.objectContaining({
						source: 'OUR_END',
						code: 'CREATE_ORDER_EXCEPTION',
						message: 'Network Error',
						step: 'CREATE_ORDER',
					}),
				}
			);
		});
	});

	describe('createPayment', () => {
		it('posts JSON to the S2S endpoint with acquirer metadata', async () => {
			axios.post.mockResolvedValueOnce({ data: { esito: 'OK' } });

			const res = await client.createPayment({ apiKey: 'A' }, credential, 'REQ10', baseOrder);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://xpaysandbox.nexigroup.com/ecomm/api/paga/autenticazione3DS');
			expect(body).toEqual({ apiKey: 'A' });
			expect(cfg.headers).toEqual(expect.objectContaining({ 'Content-Type': 'application/json' }));
			expect(cfg.metadata).toEqual(expect.objectContaining({ name: 'NEXI', type: 'SL', steps: Steps.createOrder }));
			expect(res).toEqual({ esito: 'OK' });
		});
	});

	describe('statusCheck', () => {
		const okCallback = {
			codTrans: 'TXN_001',
			esito: 'OK',
			importo: '12345',
			divisa: 'EUR',
			data: '20260708',
			orario: '120000',
			codAut: 'AUT01',
		};

		it('returns success on a MAC-valid OK callback', async () => {
			const cb = { ...okCallback, mac: buildResultMac(okCallback, credential.SECRET_KEY) };

			const res = await client.statusCheck('REQ11', { ...baseOrder, callbackdata: cb }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('OK');
			expect(res.data.payment_id).toBe('AUT01');
			expect(res.data.failure_source).toBeUndefined();
			expect(Order.updateOne).toHaveBeenCalledWith({ _id: baseOrder._id }, { acquirer_transaction_id: 'AUT01' });
		});

		it('classifies a MAC-valid KO callback as ACQUIRER', async () => {
			const ko = { ...okCallback, esito: 'KO', codAut: '', codiceEsito: '117', messaggio: 'Transazione negata' };
			const cb = { ...ko, mac: buildResultMac(ko, credential.SECRET_KEY) };

			const res = await client.statusCheck('REQ12', { ...baseOrder, callbackdata: cb }, credential);

			expect(res.success).toBe(false);
			expect(res.data.failure_source).toBe('ACQUIRER');
			expect(res.data.failure_code).toBe('117');
			expect(res.data.failure_step).toBe('AUTHORIZATION');
		});

		it('returns OUR_END MAC_MISMATCH on a tampered callback MAC', async () => {
			const tampered = { ...okCallback, importo: '99999', mac: buildResultMac(okCallback, credential.SECRET_KEY) };

			const res = await client.statusCheck('REQ13', { ...baseOrder, callbackdata: tampered }, credential);

			expect(res.success).toBe(false);
			expect(res.data.status_code).toBe('MAC_MISMATCH');
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_step).toBe('PAYMENT_RESPONSE');
		});

		it('polls the order-status API when no callback params are present', async () => {
			axios.post.mockResolvedValueOnce({
				data: { esito: 'OK', report: [{ dettaglio: [{ stato: 'Contabilizzato', codiceAutorizzazione: 'AUT02' }] }] },
			});

			const res = await client.statusCheck('REQ14', { ...baseOrder, callbackdata: {} }, credential);

			expect(res.success).toBe(true);
			expect(res.data.status_code).toBe('Contabilizzato');
			expect(res.data.payment_id).toBe('AUT02');
		});
	});

	describe('refund', () => {
		it('posts a MAC-signed storno with the converted (minor-unit) amount', async () => {
			convertRefundAmount.mockReturnValueOnce(5555);
			axios.post.mockResolvedValueOnce({ data: { esito: 'OK', idOperazione: 'RF-1' } });

			const res = await client.refund('REQ15', baseOrder, credential, 55.55);

			const [url, body, cfg] = axios.post.mock.calls[0];
			expect(url).toBe('https://xpaysandbox.nexigroup.com/ecomm/api/bo/storna');
			expect(body).toEqual(
				expect.objectContaining({
					apiKey: credential.ALIAS,
					codiceTransazione: baseOrder.trans_id,
					importo: 5555,
					mac: expect.any(String),
				})
			);
			expect(cfg.metadata).toEqual(expect.objectContaining({ steps: Steps.refundOrder }));
			expect(convertRefundAmount).toHaveBeenCalledWith(55.55, 'NEXI', 'SL');
			expect(res).toEqual({ success: true, status_code: 'OK', refundid: 'RF-1', raw_response: expect.any(Object) });
		});

		it('returns a normalized error on failure', async () => {
			const err = new Error('Bad');
			err.response = { status: 400, data: { messaggio: 'Bad' } };
			axios.post.mockRejectedValueOnce(err);

			const res = await client.refund('REQ16', baseOrder, credential, 10);

			expect(res.success).toBe(false);
			expect(res.message).toBe('Bad');
			expect(res.error_code).toBe(400);
		});
	});

	describe('webhook', () => {
		const notify = {
			codTrans: 'TXN_001',
			esito: 'OK',
			importo: '12345',
			divisa: 'EUR',
			data: '20260708',
			orario: '120000',
			codAut: 'AUT01',
		};

		it('verifies a valid notification MAC', async () => {
			const data = { ...notify, mac: buildResultMac(notify, credential.SECRET_KEY) };

			const res = await client.webhook('REQ17', data, credential);

			expect(res.verified).toBe(true);
			expect(res.data.payment_ref).toBe('TXN_001');
			expect(res.data.failure_source).toBeUndefined();
		});

		it('rejects a tampered notification MAC as OUR_END', async () => {
			const res = await client.webhook('REQ18', { ...notify, mac: 'deadbeef' }, credential);

			expect(res.verified).toBe(false);
			expect(res.data.failure_source).toBe('OUR_END');
			expect(res.data.failure_code).toBe('MAC_MISMATCH');
			expect(res.data.failure_step).toBe('WEBHOOK');
		});
	});
});
