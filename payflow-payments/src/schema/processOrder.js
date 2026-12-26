const { z } = require('zod');

const upiVpaRegex = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

const upiDetailsSchema = z.object({
	vpa: z.string().regex(upiVpaRegex, 'Invalid VPA format'),
});

const cardDetailsSchema = z.object({
	card_type: z.string().nonempty('Card type is required'),
	card_payment_token: z.string().optional(),
	card_number: z.string().optional(),
	exp_date: z.string().optional(),
	card_cvv: z.string().nonempty('CVV is required'),
	card_holder_name: z.string().optional(),
});

const paymentMethodDetailsSchema = z
	.object({
		type: z.enum(['UPI', 'CARD', 'WL', 'NETBANKING', 'NeuCoins'], {
			required_error: 'Payment method type is required',
		}),
		upi: upiDetailsSchema.optional(),
		provider: z.string().optional(),
		bank_code: z.string().optional(),
		card_details: cardDetailsSchema.optional(),
	})
	.superRefine((val, ctx) => {
		if (val.type === 'UPI') {
			if (!val.upi?.vpa) {
				ctx.addIssue({
					path: ['upi', 'vpa'],
					code: z.ZodIssueCode.custom,
					message: 'VPA is required for UPI payments',
				});
			}
		}
		if (val.type === 'WL' && !val.provider) {
			ctx.addIssue({
				path: ['provider'],
				code: z.ZodIssueCode.custom,
				message: 'Provider is required for wallet payments',
			});
		}
		if (val.type === 'NETBANKING' && !val.bank_code) {
			ctx.addIssue({
				path: ['bank_code'],
				code: z.ZodIssueCode.custom,
				message: 'Bank code is required for netbanking payments',
			});
		}
		if (val.type === 'CARD' && !val.card_details) {
			ctx.addIssue({
				path: ['card_details'],
				code: z.ZodIssueCode.custom,
				message: 'Card details are required for card payments',
			});
		}
	});

const processOrderSchema = z
	.object({
		payment_token: z.string().nonempty('Payment token is required'),
		authorization_id: z.string().nullable().optional().default(''),
		payment_method_details: paymentMethodDetailsSchema,
	})
	.passthrough(); // Allow unknown properties

module.exports = (req, res, next) => {
	try {
		const validatedData = processOrderSchema.parse(req.body);
		req.body = validatedData;
		next();
	} catch (error) {
		console.log('error:', error);
		res.status(400).send({
			status: false,
			message: 'Invalid request',
			errors: error.errors,
		});
	}
};

module.exports.processOrderSchema = processOrderSchema;
