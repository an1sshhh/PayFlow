const { z } = require('zod');

/**
 * Validation for the direct (S2S) seamless intent flow.
 *
 * The merchant either:
 *  - sends raw card details (`card_details`), OR
 *  - references a saved card via `additional_info.card_token_details`
 *    (`payflow_id` + `card_token`) — same mechanism as the standard intent flow.
 *    In token mode the PAN/expiry/holder are resolved server-side from the
 *    vault; only the CVV is supplied per request (tokens never store the CVV).
 *
 * The base intent fields are validated by the `validateIntent` middleware; this
 * schema validates the card inputs.
 */
const cvvSchema = z.string().refine((val) => /^\d{3,4}$/.test(val), { message: 'card_cvv must be 3-4 digits' });

const cardDetailsSchema = z
	.object({
		card_number: z
			.string()
			.transform((val) => val.replace(/\s+/g, ''))
			.refine((val) => /^\d{12,19}$/.test(val), { message: 'card_number must be 12-19 digits' })
			.optional(),
		exp_date: z
			.string()
			.refine((val) => /^\d{2}\s*\/\s*\d{2}$/.test(val), { message: 'exp_date must be in MM/YY format' })
			.optional(),
		card_cvv: cvvSchema.optional(),
		card_holder_name: z.string().trim().optional(),
	})
	.passthrough();

const cardTokenDetailsSchema = z.object({
	payflow_id: z.string().trim().nonempty({ message: 'payflow_id is required' }),
	card_token: z.string().trim().nonempty({ message: 'card_token is required' }),
});

const directIntentSchema = z
	.object({
		card_details: cardDetailsSchema.optional(),
		additional_info: z.object({ card_token_details: cardTokenDetailsSchema.optional() }).passthrough().optional(),
	})
	.passthrough()
	.superRefine((val, ctx) => {
		const token = val.additional_info?.card_token_details;
		const hasToken = !!(token && token.payflow_id && token.card_token);
		const card = val.card_details || {};

		if (hasToken) {
			// Token mode: PAN/expiry/holder resolved from the vault; CVV required here.
			if (!card.card_cvv) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: 'card_details.card_cvv is required when paying with a card token',
					path: ['card_details', 'card_cvv'],
				});
			}
			return;
		}

		// Raw card mode: all card_details fields are required.
		const required = ['card_number', 'exp_date', 'card_cvv', 'card_holder_name'];
		for (const field of required) {
			if (!card[field]) {
				ctx.addIssue({
					code: z.ZodIssueCode.custom,
					message: `card_details.${field} is required (or provide additional_info.card_token_details)`,
					path: ['card_details', field],
				});
			}
		}
	});

/**
 * @param {object} body - request body
 * @returns {{ success: true, data: { card_details?: object, card_token_details?: object } }
 *           | { success: false, message: string }}
 */
function validateDirectIntent(body) {
	const result = directIntentSchema.safeParse(body);
	if (!result.success) {
		const message = result.error.issues
			.map((issue) => (issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message))
			.join(', ');
		return { success: false, message };
	}
	return {
		success: true,
		data: {
			card_details: result.data.card_details,
			card_token_details: result.data.additional_info?.card_token_details,
		},
	};
}

module.exports = { validateDirectIntent };
