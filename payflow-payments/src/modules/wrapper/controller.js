const moment = require('moment');

const wrapperService = require('./service');

exports.callWrapperIntent = async (req, res) => {
	try {
		// Business logger kept
		console.orderlog(
			req.body?.ORDER_ID,
			`Grezpay-Wrapper: Payment Raw Request ${moment().format('YYYY-MM-DD HH:mm:ss')}`,
			req.body
		);

		const result = await wrapperService.processIntent(req.body, req, res);
		if (result.redirect) return res.redirect(result.redirect);
		return res.status(result.status ? 200 : 400).json(result);
	} catch (err) {
		return res.status(500).json({ status: false, message: 'Internal error' });
	}
};

exports.grezpayStatusCheck = async (req, res) => {
	try {
		console.orderlog(
			req.query.ORDER_ID,
			`Grezpay-Wrapper: Status Check Raw Request ${moment().format('YYYY-MM-DD HH:mm:ss')}`,
			req.query
		);

		const result = await wrapperService.statusCheck(req.query);
		if (result.responseCode) return res.json(result);
		return res.status(result.status ? 200 : 400).json(result);
	} catch (err) {
		return res.status(500).json({ status: false, message: 'Internal error' });
	}
};
