const { createIntentSchema } = require('./intent.js');

// Only the saved-card token rules are under test; other missing intent fields are ignored.
const tokenIssues = (additional_info) => {
	const result = createIntentSchema.safeParse({ additional_info });
	if (result.success) return [];
	return result.error.issues
		.filter((issue) => issue.path[0] === 'additional_info')
		.map((issue) => `${issue.path.slice(1).join('.')}: ${issue.message}`);
};

const TOKEN = { card_token: 'tok_1', payflow_id: 'vp_1' };

describe('createIntentSchema — card_token_details', () => {
	it('accepts cust_id + card_token + payflow_id', () => {
		expect(tokenIssues({ cust_id: 'CUST001', card_token_details: TOKEN })).toEqual([]);
	});

	it('requires cust_id when paying with a saved token', () => {
		expect(tokenIssues({ card_token_details: TOKEN })).toEqual([
			'cust_id: cust_id is required when paying with card_token_details',
		]);
	});

	it('rejects an empty cust_id', () => {
		expect(tokenIssues({ cust_id: '  ', card_token_details: TOKEN })).toHaveLength(1);
	});

	it('rejects a missing card_token or payflow_id', () => {
		expect(tokenIssues({ cust_id: 'CUST001', card_token_details: { card_token: 'tok_1' } })).toEqual([
			'card_token_details.payflow_id: payflow_id must be a non-empty string',
		]);
	});

	it('rejects query operators in place of the values', () => {
		expect(
			tokenIssues({
				cust_id: { $ne: null },
				card_token_details: { card_token: { $ne: null }, payflow_id: { $ne: null } },
			})
		).toHaveLength(3);
	});

	it('does not require cust_id when no saved token is used', () => {
		expect(tokenIssues({ foo: 'bar' })).toEqual([]);
		expect(tokenIssues(undefined)).toEqual([]);
	});
});
