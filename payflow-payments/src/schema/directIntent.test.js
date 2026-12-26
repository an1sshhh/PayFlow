const { validateDirectIntent } = require('./directIntent.js');

describe('validateDirectIntent', () => {
	const validCard = {
		card_number: '4111 1111 1111 1111',
		exp_date: '12/30',
		card_cvv: '123',
		card_holder_name: 'A B',
	};

	it('accepts a valid card and strips spaces from the number', () => {
		const res = validateDirectIntent({ amount: '100', card_details: validCard });
		expect(res.success).toBe(true);
		expect(res.data.card_details.card_number).toBe('4111111111111111');
		expect(res.data.card_details.exp_date).toBe('12/30');
	});

	it('rejects a missing card_details object', () => {
		const res = validateDirectIntent({ amount: '100' });
		expect(res.success).toBe(false);
		expect(res.message).toMatch(/card_details/i);
	});

	it('rejects an invalid card number', () => {
		const res = validateDirectIntent({ card_details: { ...validCard, card_number: '12ab' } });
		expect(res.success).toBe(false);
		expect(res.message).toMatch(/card_number/);
	});

	it('rejects a bad expiry format (MM/YYYY not allowed)', () => {
		const res = validateDirectIntent({ card_details: { ...validCard, exp_date: '12/2030' } });
		expect(res.success).toBe(false);
		expect(res.message).toMatch(/exp_date/);
	});

	it('rejects a bad cvv', () => {
		const res = validateDirectIntent({ card_details: { ...validCard, card_cvv: '12' } });
		expect(res.success).toBe(false);
		expect(res.message).toMatch(/card_cvv/);
	});

	it('rejects an empty cardholder name', () => {
		const res = validateDirectIntent({ card_details: { ...validCard, card_holder_name: '  ' } });
		expect(res.success).toBe(false);
		expect(res.message).toMatch(/card_holder_name/);
	});

	describe('card token mode', () => {
		const token = { payflow_id: 'vp_1', card_token: 'tok_1' };

		it('accepts card_token_details + cvv (no raw PAN required)', () => {
			const res = validateDirectIntent({
				additional_info: { card_token_details: token },
				card_details: { card_cvv: '123' },
			});
			expect(res.success).toBe(true);
			expect(res.data.card_token_details).toEqual(token);
			expect(res.data.card_details.card_cvv).toBe('123');
		});

		it('rejects card token without cvv', () => {
			const res = validateDirectIntent({ additional_info: { card_token_details: token } });
			expect(res.success).toBe(false);
			expect(res.message).toMatch(/card_cvv/);
		});

		it('rejects card_token_details missing payflow_id', () => {
			const res = validateDirectIntent({
				additional_info: { card_token_details: { card_token: 'tok_1' } },
				card_details: { card_cvv: '123' },
			});
			expect(res.success).toBe(false);
			// payflow_id missing → token not recognised → falls back to raw-card requirements
			expect(res.message).toMatch(/card_number|payflow_id/);
		});
	});
});
