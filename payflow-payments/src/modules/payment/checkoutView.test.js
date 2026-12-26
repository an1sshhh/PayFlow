const { resolveCheckoutView } = require('./util.js');

describe('resolveCheckoutView', () => {
	it.each(['seamless', 'seamless_bookingBash1', 'hostpage_curacao'])('keeps the existing page %s', (template) => {
		expect(resolveCheckoutView(template, 'mbank_seamless')).toBe(template);
	});

	it.each([undefined, '', 'no_such_page'])('uses the default page for template %p', (template) => {
		expect(resolveCheckoutView(template, 'seamless')).toBe('seamless');
	});
});
