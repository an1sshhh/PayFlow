const { z } = require('zod');

const processOrderQRSchema = z
	.object({
		payment_token: z.string().nonempty('Payment token is required'),
	});

module.exports = (req, res, next) => {
	// validate request body against schema
	try {
		const validatedData = processOrderQRSchema.parse(req.body);
		req.body = validatedData;
		next();
	} catch (error) {
		console.dblog('Invalid Order', req.body);
		res.status(400);
		res.send({
			status: false,
			message: 'Invalid request',
			errors: error.errors,
		});
	}
};

module.exports.processOrderQRSchema = processOrderQRSchema;
