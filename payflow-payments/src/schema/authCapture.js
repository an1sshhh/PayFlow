const { z } = require('zod');

const createAuthCaptureSchema = z
	.object({
		id: z.string().nonempty('Order ID is required'),
		token: z.string().optional().nullable(),
	});
const createTokenSchema = z
	.object({
		token: z.string({ required_error: 'Token is required' }),
	}); // disallow unknown keys

module.exports = { createAuthCaptureSchema, createTokenSchema };
