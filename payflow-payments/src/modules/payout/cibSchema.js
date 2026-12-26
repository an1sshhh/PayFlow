const { z } = require('zod');

// CIB Registration schema
const cibRegistrationSchema = z
	.object({
		AGGRNAME: z.string().min(1).max(32),
		AGGRID: z.string().min(1).max(100),
		CORPID: z.string().min(1).max(32),
		USERID: z.string().min(1).max(32),
		URN: z.string().min(1).max(40),
		// ALIASID must be present but can be null (explicitly provided)
		ALIASID: z.any().nullable(),
	})
	.strict();

module.exports = {
	cibRegistrationSchema,
};
