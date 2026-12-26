const { parseAndValidateWebhookData, parseWebhookData } = require('./webhook.js');
const WebhookTypes = require('../../types/webhookTypes.js');

// parseWebhookData is the gate every acquirer webhook passes through: a missing
// or wrong mapping makes handleAcquirerWebHook reject the callback with a 400
// before the acquirer client ever runs. These tests pin the routing table and the
// payload shapes that were derived from each client's webhook() implementation.
describe('acquirer webhook routing', () => {
	describe('WebhookTypes table', () => {
		it('maps every slug to a value the dispatcher can split into [acquirer, mode]', () => {
			// handleAcquirerWebHook does `acquirer_name.split('_')` and destructures two
			// entries, so a value with any other number of underscores cannot resolve.
			const malformed = Object.entries(WebhookTypes).filter(([, value]) => value.split('_').length !== 2);
			expect(malformed).toEqual([]);
		});

		it('never points two slugs at the same acquirer and mode', () => {
			const values = Object.values(WebhookTypes);
			expect(values.length).toBe(new Set(values).size);
		});

		it('keeps the pre-existing live slugs unchanged', () => {
			// These are published webhook URLs registered with acquirers; renaming one
			// silently breaks that acquirer's callbacks in production.
			expect(WebhookTypes).toMatchObject({
				razwebhook: 'RAZORPAY_NONSEAMLESS',
				juspay: 'JUSPAY_NONSEAMLESS',
				tap: 'TAP_NONSEAMLESS',
				urbanledgernsl: 'URBANLEDGER_NONSEAMLESS',
				hyperpaysl: 'HYPERPAY_SEAMLESS',
				payglocalsl: 'PAYGLOCAL_SEAMLESS',
			});
		});
	});

	describe('parseWebhookData mappings', () => {
		it.each([
			[
				'ADYEN_NONSEAMLESS',
				{
					notificationItems: [{ NotificationRequestItem: { merchantReference: 'TXN-1', eventCode: 'AUTHORISATION' } }],
				},
				'TXN-1',
			],
			// Adyen also posts a single un-nested item in some configurations.
			['ADYEN_NONSEAMLESS', { NotificationRequestItem: { merchantReference: 'TXN-2' } }, 'TXN-2'],
			['AIRWALLEX_NONSEAMLESS', { data: { object: { merchant_order_id: 'TXN-3', status: 'SUCCEEDED' } } }, 'TXN-3'],
			['TABBY_NONSEAMLESS', { payment: { order: { reference_id: 'TXN-4' }, status: 'AUTHORIZED' } }, 'TXN-4'],
			['STRIPE_SEAMLESS', { data: { object: { metadata: { trans_id: 'TXN-5' } } } }, 'TXN-5'],
			['PAYPAL_NONSEAMLESS', { resource: { purchase_units: [{ reference_id: 'TXN-6' }] } }, 'TXN-6'],
			['CHECKOUT_NONSEAMLESS', { data: { reference: 'TXN-7', status: 'Authorized' } }, 'TXN-7'],
			['NEXI_NONSEAMLESS', { codTrans: 'TXN-8', esito: 'OK', importo: '1000', divisa: 'EUR' }, 'TXN-8'],
			['ALMA_NONSEAMLESS', { payment: { custom_data: { order_id: 'TXN-9' } } }, 'TXN-9'],
			['MPESA_NONSEAMLESS', { Body: { stkCallback: { CheckoutRequestID: 'TXN-10', ResultCode: 0 } } }, 'TXN-10'],
		])('%s resolves trans_id from the acquirer payload', (acquirer, payload, expected) => {
			const result = parseWebhookData(acquirer, payload);
			expect(result.success).toBe(true);
			expect(result.data.trans_id).toBe(expected);
		});

		it('walks array indices written as bare path segments', () => {
			// getNestedValue splits on '.', so 'purchase_units.0.reference_id' indexes
			// the array with the string key '0'.
			const result = parseWebhookData('PAYPAL_SEAMLESS', {
				resource: { purchase_units: [{ reference_id: 'FIRST' }, { reference_id: 'SECOND' }] },
			});
			expect(result.data.trans_id).toBe('FIRST');
		});

		it('reads amount and currency only for acquirers whose client reads them', () => {
			const nexi = parseWebhookData('NEXI_NONSEAMLESS', { codTrans: 'T', importo: '1000', divisa: 'EUR' });
			expect(nexi.data.amount).toBe('1000');
			expect(nexi.data.curr_code).toBe('EUR');
			// Adyen's client never reads amount/currency, so the mapping omits them.
			const adyen = parseWebhookData('ADYEN_NONSEAMLESS', { merchantReference: 'T' });
			expect(adyen.data).not.toHaveProperty('amount');
			expect(adyen.data).not.toHaveProperty('curr_code');
		});

		it('reports an unsupported acquirer instead of throwing', () => {
			const result = parseWebhookData('NOT_A_REAL_ACQUIRER', { foo: 'bar' });
			expect(result.success).toBe(false);
			expect(result.error).toMatch(/Unsupported acquirer/);
		});

		it('fails validation when the required trans_id is absent', () => {
			const result = parseAndValidateWebhookData('ADYEN_NONSEAMLESS', { notificationItems: [] }, ['trans_id']);
			expect(result.isValid).toBe(false);
		});
	});

	// These acquirers cannot be mapped: the merchant reference is encrypted, is
	// positional, or only exists after an API re-fetch. They are deliberately left
	// out of parseWebhookData rather than given invented paths, so they must fail
	// loudly instead of silently mis-parsing.
	describe('deliberately unmapped acquirers', () => {
		it.each([
			['2C2P_NONSEAMLESS', 'JWT-only payload'],
			['PAYOO_NONSEAMLESS', 'AES-encrypted data blob'],
			['PAY10_NONSEAMLESS', 'encrypted encData blob'],
			['MOLLIE_NONSEAMLESS', 'body carries only a payment id'],
			['HELCIM_NONSEAMLESS', 'body carries only { id, type }'],
			['DPO_NONSEAMLESS', 'token-only body'],
			['PESAPAL_NONSEAMLESS', 'tracking id only'],
			['THEMAP_NONSEAMLESS', 'webhook() is a stub'],
			['MYO_NONSEAMLESS', 'webhook() is a stub'],
		])('%s has no mapping (%s)', (acquirer) => {
			expect(parseWebhookData(acquirer, {}).success).toBe(false);
		});
	});
});
