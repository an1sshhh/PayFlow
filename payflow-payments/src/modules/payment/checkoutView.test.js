const { resolveCheckoutView, tryAcquirer } = require('./util.js');

describe('resolveCheckoutView', () => {
	it.each(['seamless', 'nexus-checkout', 'horizon-checkout', 'interactive'])('keeps the existing page %s', (template) => {
		expect(resolveCheckoutView(template, 'mbank_seamless')).toBe(template);
	});

	it.each([undefined, '', 'no_such_page', 'seamless_hyperpay'])('uses the default page for template %p', (template) => {
		expect(resolveCheckoutView(template, 'seamless')).toBe('seamless');
	});
});

describe('tryAcquirer', () => {
	it('refuses Juspay seamless without touching the order, so the next acquirer is tried', async () => {
		const res = await tryAcquirer(
			'r1',
			{ name: 'a1', credential: {} },
			{ _id: 'a1', type: 'juspay.seamless', code: 'JP', name: 'Juspay' },
			{ _id: 'o1', status: 'CREATED' },
			{ _id: 'm1' },
			'o1',
			{}
		);
		expect(res).toMatchObject({ success: false, shouldContinue: true });
	});
});
