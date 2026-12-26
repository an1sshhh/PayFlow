const { maskForAudit, maskSensitiveData } = require('./maskSensitiveData.js');

describe('maskSensitiveData', () => {
	it('masks the token of a checkout link under any key and in free text', () => {
		const url = 'http://localhost:4000/checkout/pay_1?token=1790000000.abcdef0123&lang=en';
		const masked = maskSensitiveData({ ref_link: url, nextAction: { url }, note: `open ${url} now` });
		const expected = 'http://localhost:4000/checkout/pay_1?token=***&lang=en';
		expect(masked).toEqual({ ref_link: expected, nextAction: { url: expected }, note: `open ${expected} now` });
	});

	it('shortens the personal data of a block list item by item', () => {
		expect(
			maskSensitiveData({
				contactEmail: 'owner@example.com',
				blockedEmails: ['fraud@example.com'],
				blockedPhones: ['919876543210', 919876543211],
				blockedVpas: ['shopper@okbank'],
				blockedDomains: ['spam.com'],
				contact: { phone: '9876543210', name: 'Asha' },
			})
		).toEqual({
			contactEmail: 'ow***@example.com',
			blockedEmails: ['fr***@example.com'],
			blockedPhones: ['***3210', '***3211'],
			blockedVpas: ['sh***@okbank'],
			blockedDomains: ['spam.com'],
			contact: { phone: '***3210', name: 'Asha' },
		});
	});

	it('shortens email addresses in free text', () => {
		expect(maskSensitiveData({ q: 'asha.rao@example.com' })).toEqual({ q: 'as***@example.com' });
		expect(maskSensitiveData(new Error('dup key: asha.rao@example.com')).message).toBe('dup key: as***@example.com');
	});

	it('an audit entry keeps what was changed readable, never a secret', () => {
		const lists = { contactEmail: 'ops@shop.com', blockedEmails: ['fraud1@x.com'], blockedPhones: ['919000003210'] };
		expect(maskForAudit({ after: { ...lists, note: 'ops@shop.com' } })).toEqual({
			after: { ...lists, note: 'ops@shop.com' },
		});
		expect(maskForAudit({ keySecret: 'x', email: 'asha.rao@example.com', url: '/checkout/p?token=179.ab' })).toEqual({
			keySecret: '***',
			email: 'as***@example.com',
			url: '/checkout/p?token=***',
		});
	});

	it('stays fast on a long text without an email address', () => {
		const startedAt = Date.now();
		maskSensitiveData({ description: 'a'.repeat(100000), other: 'a@'.repeat(50000) });
		expect(Date.now() - startedAt).toBeLessThan(1000);
	});
});
