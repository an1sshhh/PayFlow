const { z } = require('zod');

const transferTypeSchema = z
	.object({
		type: z.enum(['bank', 'upi', 'wallet']),
		vpa: z.string().optional(),
		account_number: z.string().optional(),
		ifsc_code: z.string().optional(),
		beneficiary_name: z.string().optional(),
		mode: z.enum(['IMPS', 'RTGS', 'NEFT']).optional(),
	})
	.superRefine((val, ctx) => {
		if (val.type === 'upi' && !val.vpa) {
			ctx.addIssue({
				path: ['vpa'],
				code: z.ZodIssueCode.custom,
				message: 'vpa is required',
			});
		}
		if (val.type === 'bank') {
			if (!val.account_number) {
				ctx.addIssue({
					path: ['account_number'],
					code: z.ZodIssueCode.custom,
					message: 'account_number is required',
				});
			}
			if (!val.ifsc_code) {
				ctx.addIssue({
					path: ['ifsc_code'],
					code: z.ZodIssueCode.custom,
					message: 'ifsc_code is required',
				});
			}
			if (!val.beneficiary_name) {
				ctx.addIssue({
					path: ['beneficiary_name'],
					code: z.ZodIssueCode.custom,
					message: 'beneficiary_name is required',
				});
			}
			if (!val.mode) {
				ctx.addIssue({
					path: ['mode'],
					code: z.ZodIssueCode.custom,
					message: 'mode is required',
				});
			}
		}
	});

const payoutTransactionSchemaWithCustomer = z.object({
	curr_code: z.string(),
	amount: z.number().positive('amount should be greater than 0'),
	purpose: z.string(),
	queue_if_low_balance: z.boolean(),
	reference_id: z.string(),
	narration: z.string(),
	customer_id: z.string().optional().nullable(),
	mode: z.string().optional().nullable(),
});

const payoutTransactionSchemaWithoutCustomer = z.object({
	curr_code: z.string(),
	amount: z.number().positive('amount should be greater than 0'),
	purpose: z.string(),
	queue_if_low_balance: z.boolean(),
	reference_id: z.string(),
	narration: z.string(),
	customer_id: z.string().optional().nullable(),
	mode: z.string().optional().nullable(),
	phonenumber: z.string(),
	transfer_type: transferTypeSchema,
});

const lastTransactionsSchema = z.object({
	limit: z.any(),
	offset: z.any(),
});

module.exports = (req, res, next) => { //NOSONAR
	if (!req.body.phonenumber) {
		req.body.phonenumber = '9999999999';
	}
	const { transfer_type, phonenumber, customer_id, amount } = req.body;

	let errorBody = {
		status: false,
		message: 'Invalid request',
		errors: '',
	};

	if (!customer_id) {
		if (amount <= 0) {
			errorBody.errors = 'amount should be greater than 0';
			return res.status(400).send(errorBody);
		}

		if (!phonenumber) {
			// phonenumber="9999999999"
			// errorBody.errors = "phonenumber is required"
			// return res.status(400).send(errorBody)
		}

		if (!transfer_type) {
			errorBody.errors = 'transfer_type required';
			return res.status(400).send(errorBody);
		}

		if (!['bank', 'upi', 'wallet'].includes(transfer_type.type)) {
			errorBody.errors = "transfer_type type must be one of ['bank', 'upi','wallet']";
			return res.status(400).send(errorBody);
		}

		if (transfer_type.type == 'upi' && !transfer_type.vpa) {
			errorBody.errors = 'vpa is required';
			return res.status(400).send(errorBody);
		}

		if (transfer_type.type == 'bank') {
			if (!transfer_type.account_number) {
				errorBody.errors = 'account_number is required';
				return res.status(400).send(errorBody);
			}
			if (!transfer_type.ifsc_code) {
				errorBody.errors = 'ifsc_code is required';
				return res.status(400).send(errorBody);
			}
			if (!transfer_type.beneficiary_name) {
				errorBody.errors = 'beneficiary_name is required';
				return res.status(400).send(errorBody);
			}
			if (!transfer_type.mode) {
				errorBody.errors = 'mode is required';
				return res.status(400).send(errorBody);
			}

			if (!['IMPS', 'RTGS', 'NEFT'].includes(transfer_type.mode)) {
				errorBody.errors = "transfer_type mode must be one of ['IMPS', 'RTGS','NEFT']";
				return res.status(400).send(errorBody);
			}
		}
	}

	// Select appropriate schema based on customer_id presence
	const schema = customer_id ? payoutTransactionSchemaWithCustomer : payoutTransactionSchemaWithoutCustomer;

	// validate request body against schema
	try {
		const validatedData = schema.parse(req.body);
		req.body = validatedData;
		next();
	} catch (error) {
		console.dblog('Invalid payout request', req.body);
		res.status(400);
		res.send({
			status: false,
			message: 'Invalid request',
			errors: error.errors,
		});
	}
};

module.exports.lastTransactions = (req, res, next) => {
	const { limit, offset } = req.body;

	let errorBody = {
		status: false,
		message: 'Invalid request',
		errors: '',
	};

	if (!limit) {
		errorBody.errors = 'limit is required';
		return res.status(400).send(errorBody);
	}

	if (!offset) {
		errorBody.errors = 'offset is required';
		return res.status(400).send(errorBody);
	}

	// validate request body against schema
	try {
		const validatedData = lastTransactionsSchema.parse(req.body);
		req.body = validatedData;
		next();
	} catch (error) {
		console.dblog('Invalid last transaction request', req.body);
		res.status(400);
		res.send({
			status: false,
			message: 'Invalid request',
			errors: error.errors,
		});
	}
};
