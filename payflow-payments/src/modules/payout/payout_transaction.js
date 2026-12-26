const Joi = require('joi');

module.exports = (req, res, next) => { //NOSONAR
	//console.log('Payout Transaction Request Body:', req.body);
	if (!req.body.phonenumber) {
		req.body.phonenumber = '9999999999';
	}
	const { transfer_type, customer_id, amount } = req.body;

	let errorResBody = {
		status: false,
		message: 'Invalid request',
		errors: '',
	};

	if (!customer_id) {
		if (amount <= 0) {
			errorResBody.errors = 'amount should be greater than 0';
			return res.status(400).send(errorResBody);
		}

		if (!transfer_type) {
			errorResBody.errors = 'transfer_type required';
			return res.status(400).send(errorResBody);
		}

		if (!['bank', 'upi', 'wallet'].includes(transfer_type.type)) {
			errorResBody.errors = "transfer_type type must be one of ['bank', 'upi','wallet']";
			return res.status(400).send(errorResBody);
		}

		if (transfer_type.type == 'upi' && !transfer_type.vpa) {
			errorResBody.errors = 'vpa is required';
			return res.status(400).send(errorResBody);
		}

		if (transfer_type.type == 'bank') {
			if (!transfer_type.account_number) {
				errorResBody.errors = 'account_number is required';
				return res.status(400).send(errorResBody);
			}
			if (!transfer_type.ifsc_code) {
				errorResBody.errors = 'ifsc_code is required';
				return res.status(400).send(errorResBody);
			}
			if (!transfer_type.beneficiary_name) {
				errorResBody.errors = 'beneficiary_name is required';
				return res.status(400).send(errorResBody);
			}
			if (!transfer_type.mode) {
				errorResBody.errors = 'mode is required';
				return res.status(400).send(errorResBody);
			}

			if (!['IMPS', 'RTGS', 'NEFT'].includes(transfer_type.mode)) {
				errorResBody.errors = "transfer_type mode must be one of ['IMPS', 'RTGS','NEFT']";
				return res.status(400).send(errorResBody);
			}
		}
	}

	// create schema object

	let joiObj = {
		curr_code: Joi.string().required(),
		amount: Joi.number().required(),
		purpose: Joi.string().required(),
		queue_if_low_balance: Joi.boolean().required(),
		reference_id: Joi.string().required(),
		narration: Joi.string().required(),
		customer_id: Joi.string().empty(''),
		mode: Joi.string().empty(''),
	};

	if (!customer_id) {
		joiObj = {
			...joiObj,
			customer_id: Joi.string().empty(''),
			phonenumber: Joi.string().required(),
			transfer_type: Joi.any().required(),
		};
	}
	const schema = Joi.object(joiObj);

	// schema options
	const schemaOptions = {
		abortEarly: false, // include all errors
		allowUnknown: false, // ignore unknown props
		stripUnknown: false, // remove unknown props
	};

	// validate request body against schema
	const { error, value } = schema.validate(req.body, schemaOptions);

	if (error) {
		//console.log('Invalid payout request', req.body);
		res.status(400);
		res.send({
			status: false,
			message: 'Invalid request',
			errors: error.details,
		});
	} else {
		// on success replace req.body with validated value and trigger next middleware function
		req.body = value;
		next();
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

	// create schema object

	let joiObj = {
		limit: Joi.any().required(),
		offset: Joi.any().required(),
	};

	joiObj = {
		...joiObj,
		limit: Joi.any().required(),
		offset: Joi.any().required(),
	};

	const schema = Joi.object(joiObj);

	// schema options
	const options = {
		abortEarly: false, // include all errors
		allowUnknown: false, // ignore unknown props
		stripUnknown: false, // remove unknown props
	};

	// validate request body against schema
	const { error, value } = schema.validate(req.body, options);

	if (error) {
		//console.log('Invalid last transaction request', req.body);
		res.status(400);
		res.send({
			status: false,
			message: 'Invalid request',
			errors: error.details,
		});
	} else {
		// on success replace req.body with validated value and trigger next middleware function
		req.body = value;
		next();
	}
};
