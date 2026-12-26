const { z } = require('zod');

const checkStatusSchema = z
	.object({
		identifier: z.string().nonempty(),
		verifySupplier: z.boolean().optional().default(false),
		api_key: z.string().optional(),
	});

module.exports = { checkStatusSchema };
