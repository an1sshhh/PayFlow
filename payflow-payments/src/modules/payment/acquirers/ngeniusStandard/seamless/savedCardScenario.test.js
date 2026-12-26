const { NgeniusstandardSeamlessClient } = require('./index.js');
const MrtCardTokenDetails = require('../../../../../database/models/mrt_card_token_details.js');
const Order = require('../../../../../database/models/order.js');

jest.mock('../../../../../config.js', () => ({
	appUrl: 'https://app.example',
	environment: 'SIT',
	ngeniusSdkUrl: 'https://sdk.example',
}));
jest.mock('../../../../../database/models/config_settings.js', () => ({ find: jest.fn().mockResolvedValue([]) }));
jest.mock('../../../../../database/models/merchant.js', () => ({}));
jest.mock('../../../../../database/models/mrt_card_token_details.js', () => ({
	findOne: jest.fn(),
	updateOne: jest.fn(),
}));
jest.mock('../../../../../database/models/order.js', () => ({ updateOne: jest.fn().mockResolvedValue({}) }));
jest.mock('../../../../../database/models/orderLogs.js', () => ({}));
jest.mock('../../../../../shared/axios/axiosLogger.js', () => {
	const fn = jest.fn();
	fn.post = jest.fn();
	fn.get = jest.fn();
	return fn;
});
jest.mock('../../../../../shared/utils/logger.js', () => ({ extraLogger: jest.fn().mockResolvedValue() }));

// A stored N-Genius token in the legacy plaintext form (not hex), so it is used as-is without keys.
const STORED_NI_TOKEN = 'dG9rZW5pemVkUGFuLy92MS8v';

const buildOrder = (cvv) => ({
	_id: 'OID-1',
	trans_id: 'TX-1',
	amount: 4000,
	curr_code: 'AED',
	customer_first_name: 'Test',
	customer_last_name: 'User',
	customer_email: 'a@b.com',
	additional_info: {
		cust_id: 'cust-1',
		card_token_details: { payflow_id: 'PAYFLOW-1', card_token: 'CARD-TOKEN-1' },
	},
	payment_method_details: {
		card_details: {
			card_number: '4111111111111111',
			exp_date: '12/30',
			card_cvv: cvv,
			card_holder_name: 'TEST USER',
		},
	},
});

describe('NgeniusstandardSeamlessClient saved-card token vs merchant scenarios', () => {
	let client;
	let savedCardSpy;
	let oneStageSpy;

	beforeEach(() => {
		jest.clearAllMocks();
		client = new NgeniusstandardSeamlessClient();
		savedCardSpy = jest
			.spyOn(client, 'createOrderWithSavedCard')
			.mockResolvedValue({ success: false, message: 'stub' });
		oneStageSpy = jest.spyOn(client, 'createOrderOneStage').mockResolvedValue({ success: false, message: 'stub' });
		MrtCardTokenDetails.findOne.mockResolvedValue({ _id: 'MRT-1', card_token_ni: STORED_NI_TOKEN });
	});

	it.each([
		['scenario_1', { scenario_1: true, scenario_2: false }],
		['scenario_2', { scenario_1: false, scenario_2: true }],
	])('charges with the stored N-Genius token when %s is on', async (_label, flags) => {
		await client.createOrder('REQ', buildOrder(undefined), { ...flags, max_token_limit: 100000 }, {});

		expect(savedCardSpy).toHaveBeenCalledTimes(1);
		expect(savedCardSpy.mock.calls[0][3].cardToken).toBe(STORED_NI_TOKEN);
		expect(oneStageSpy).not.toHaveBeenCalled();
	});

	it('charges the card with the CVV instead of the token when both scenarios are off', async () => {
		await client.createOrder(
			'REQ',
			buildOrder('123'),
			{ scenario_1: false, scenario_2: false, max_token_limit: 100000 },
			{}
		);

		expect(savedCardSpy).not.toHaveBeenCalled();
		expect(oneStageSpy).toHaveBeenCalledTimes(1);
		expect(oneStageSpy.mock.calls[0][1].cvv).toBe('123');
	});

	it('refuses a submit without CVV when both scenarios are off, rather than using the token', async () => {
		const res = await client.createOrder('REQ', buildOrder(undefined), { scenario_1: false, scenario_2: false }, {});

		expect(savedCardSpy).not.toHaveBeenCalled();
		expect(oneStageSpy).not.toHaveBeenCalled();
		expect(res.success).toBe(false);
		expect(Order.updateOne).toHaveBeenCalledWith(
			{ _id: 'OID-1' },
			expect.objectContaining({ failure_reason: expect.objectContaining({ code: 'SAVED_CARD_TOKEN_UNUSABLE' }) })
		);
	});
});
