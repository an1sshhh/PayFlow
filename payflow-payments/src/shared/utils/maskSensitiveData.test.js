const { maskSensitiveData } = require('./maskSensitiveData.js');

describe('maskSensitiveData — JSON nested in a string value', () => {
	const payload = {
		order: {
			_embedded: {
				payment: [
					{
						authResponse: { authorizationCode: 'AB0012', rrn: '000000123456', resultCode: '00' },
						paymentMethod: { cardholderName: 'nisha', pan: '230377******0408' },
					},
				],
			},
		},
	};

	it('masks sensitive keys inside a webhook rawBody string', () => {
		const masked = maskSensitiveData({ rawBody: JSON.stringify(payload) });
		const inner = JSON.parse(masked.rawBody);
		const payment = inner.order._embedded.payment[0];

		expect(masked.rawBody).not.toContain('AB0012');
		expect(masked.rawBody).not.toContain('000000123456');
		expect(masked.rawBody).not.toContain('nisha');
		expect(payment.authResponse.authorizationCode).toBe('A****2');
		expect(payment.authResponse.resultCode).toBe('00');
	});

	it('masks the parsed body and the rawBody string identically', () => {
		const masked = maskSensitiveData({ body: payload, rawBody: JSON.stringify(payload) });
		expect(JSON.parse(masked.rawBody)).toEqual(masked.body);
	});

	it('leaves non-JSON strings that start with a brace to pattern masking', () => {
		const masked = maskSensitiveData({ note: '{not json' });
		expect(masked.note).toBe('{not json');
	});
});

describe('maskSensitiveData — HTTP headers', () => {
	it('leaves the standard Keep-Alive header readable', () => {
		expect(maskSensitiveData({ 'Keep-Alive': 'timeout=5' })).toEqual({ 'Keep-Alive': 'timeout=5' });
	});

	it('leaves the Chrome client-hint header Sec-CH-UA-Mobile readable', () => {
		expect(maskSensitiveData({ 'sec-ch-ua-mobile': '?0' })).toEqual({ 'sec-ch-ua-mobile': '?0' });
	});

	it('still masks a real phone number under a mobile key', () => {
		expect(maskSensitiveData({ customer_mobile: '7612345687' }).customer_mobile).not.toContain('12345');
	});

	it('still masks api-key style headers', () => {
		expect(maskSensitiveData({ 'X-Api-Key': 'sk_live_1234567890abcdef' })['X-Api-Key']).not.toContain('1234567890');
	});

	it.each(['X-Client-Ip-Address', 'x-client-ip-address', 'X-CLIENT-IP-ADDRESS'])(
		'leaves the %s header readable so a rejected request can be traced by IP',
		(name) => {
			expect(maskSensitiveData({ [name]: '110.173.189.58' })).toEqual({ [name]: '110.173.189.58' });
		}
	);

	it('leaves X-Client-Ip-Address readable inside a Tier-1 style request log while other headers stay masked', () => {
		const masked = maskSensitiveData({
			method: 'POST',
			headers: { password: '********', 'X-Client-Ip-Address': '12.22.22.4', 'X-Api-Key': 'sk_live_1234567890abcdef' },
		});
		expect(masked.headers['X-Client-Ip-Address']).toBe('12.22.22.4');
		expect(masked.headers['X-Api-Key']).not.toContain('1234567890');
	});

	it.each(['203.0.113.7, 10.1.1.1', '2001:db8::1', '::ffff:10.0.0.1'])(
		'leaves an IP list readable under X-Client-Ip-Address (%s)',
		(value) => {
			expect(maskSensitiveData({ 'X-Client-Ip-Address': value })['X-Client-Ip-Address']).toBe(value);
		}
	);

	it('masks an X-Client-Ip-Address value that is not an IP, so the header cannot carry a card number or email into the logs', () => {
		const value = 'john@example.com 4111111111111111 +971501234567';
		const masked = maskSensitiveData({ 'X-Client-Ip-Address': value })['X-Client-Ip-Address'];
		expect(masked).not.toBe(value);
		expect(masked).not.toContain('4111111111111111');
		expect(masked).not.toContain('john@example.com');
	});

	it.each(['unknown', '203.0.113.7, unknown', ''])('masks the non-IP X-Client-Ip-Address value "%s"', (value) => {
		const masked = maskSensitiveData({ 'X-Client-Ip-Address': value })['X-Client-Ip-Address'];
		if (value) expect(masked).not.toBe(value);
		else expect(masked).toBe('');
	});

	it.each(['customer_address', 'billing_address', 'X-Client-Ip-Address-Extra'])(
		'still masks the address-like key %s',
		(key) => {
			expect(maskSensitiveData({ [key]: '12 Marina Walk Dubai' })[key]).not.toBe('12 Marina Walk Dubai');
		}
	);
});
