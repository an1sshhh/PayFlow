const { z } = require('zod');

const reconItemSchema = z.object({
	transaction_id: z.string().trim().nonempty('transaction_id is required'),
	merchant_token: z.string().trim().nonempty('merchant_token is required'),
	terminal_id: z.string().trim().nonempty('terminal_id is required'),
	mid: z.string().trim().nonempty('mid is required'),
	amount: z.number().nonnegative('amount must be positive').int('amount must be an integer'),
	currency: z.string().trim().nonempty('currency is required'),
	redeem_point: z.number().nonnegative('redeem_point is required'),
	redeem_amount: z.number().nonnegative().optional(),
	status_code: z.string().trim().nonempty('status_code is required'),
	status: z.string().trim().nonempty('status is required'),
	txn_datetime: z.preprocess(
		(arg) => {
			if (typeof arg === 'string' || arg instanceof Date) return new Date(arg);
		},
		z.date()
	),
});

const reconBulkSchema = z.object({
	transactions: z
		.array(reconItemSchema)
		.min(1, 'transactions must be a non-empty array'),
});

// Keep reconSchema as alias for backward compatibility
const reconSchema = reconItemSchema;

module.exports = { reconSchema, reconItemSchema, reconBulkSchema };