const { buildWebhookEnvelope, resolveWebhookTransactionId } = require('../service.js');

// Acquirer clients disagree on how they read their argument and what they return.
// These two adapters are what let one dispatcher serve all of them, so both the
// old and the new client shapes are pinned here.
describe('webhook envelope adapter', () => {
	const payload = { orderid: 'TXN-1', status: 'success', data: { reference: 'TXN-1' } };
	const context = { headers: { 'x-signature': 'abc' }, rawBody: '{"orderid":"TXN-1"}', query: { q: '1' } };

	describe('buildWebhookEnvelope', () => {
		it('exposes payload fields at the top level for flat readers', () => {
			// Older clients read straight off the argument, e.g. `webhookData.orderid`.
			const env = buildWebhookEnvelope(payload, context);
			expect(env.orderid).toBe('TXN-1');
			expect(env.status).toBe('success');
		});

		it('also exposes the payload as `body` for clients that destructure it', () => {
			// Newer clients do `const { headers, rawBody, body } = webhookData`, and many
			// have no `|| webhookData` fallback — they read {} without this.
			const env = buildWebhookEnvelope(payload, context);
			expect(env.body).toBe(payload);
			expect(env.body.data.reference).toBe('TXN-1');
		});

		it('satisfies the `webhookData?.body || webhookData` idiom', () => {
			const env = buildWebhookEnvelope(payload, context);
			expect(env?.body || env).toBe(payload);
		});

		it('carries the request context needed for signature verification', () => {
			const env = buildWebhookEnvelope(payload, context);
			expect(env.headers).toEqual({ 'x-signature': 'abc' });
			expect(env.rawBody).toBe('{"orderid":"TXN-1"}');
			expect(env.query).toEqual({ q: '1' });
		});

		it('defaults context fields so destructuring never yields undefined', () => {
			const env = buildWebhookEnvelope(payload);
			expect(env.headers).toEqual({});
			expect(env.rawBody).toBe('');
			expect(env.query).toEqual({});
		});

		it('attaches credential only when one was resolved', () => {
			expect(buildWebhookEnvelope(payload, context, { SECRET: 's' }).credential).toEqual({ SECRET: 's' });
			expect(buildWebhookEnvelope(payload, context)).not.toHaveProperty('credential');
		});

		it('tolerates a non-object payload without throwing', () => {
			// Some acquirers post form-encoded or empty bodies.
			expect(buildWebhookEnvelope(undefined).body).toBeUndefined();
			expect(buildWebhookEnvelope('raw-string').body).toBe('raw-string');
			expect(buildWebhookEnvelope([1, 2]).body).toEqual([1, 2]);
		});
	});

	describe('resolveWebhookTransactionId', () => {
		it('prefers a legacy top-level transaction_id', () => {
			expect(resolveWebhookTransactionId({ transaction_id: 'LEGACY' }, 'PARSED')).toBe('LEGACY');
		});

		it('falls back to data.payment_ref for the newer return shape', () => {
			expect(resolveWebhookTransactionId({ success: true, data: { payment_ref: 'NEW' } }, 'PARSED')).toBe('NEW');
		});

		it('falls back to the parsed trans_id when the client returns neither', () => {
			// e.g. Helcim returns payment_ref: '' — the mapping is the only source left.
			expect(resolveWebhookTransactionId({ data: { payment_ref: '' } }, 'PARSED')).toBe('PARSED');
			expect(resolveWebhookTransactionId({ success: true }, 'PARSED')).toBe('PARSED');
		});

		it('returns empty string when nothing can be resolved, so the caller 400s', () => {
			expect(resolveWebhookTransactionId({}, undefined)).toBe('');
			expect(resolveWebhookTransactionId(null, null)).toBe('');
		});
	});
});
