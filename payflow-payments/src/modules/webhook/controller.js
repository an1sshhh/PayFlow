const { HttpStatus } = require('../../types/enums/httpStatusCode');
const webhookService = require('../services/webhook.service');

exports.qpayWebhook = async (req, res) => {
	try {
		const result = await webhookService.handleQPayWebhook(req.body);
		return res.status(result.status ? HttpStatus.OK : HttpStatus.BAD_REQUEST).json(result);
	} catch (err) {
		return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ status: false, message: 'Internal error' });
	}
};

exports.callWebhook = async (req, res) => {
	try {
		const result = await webhookService.handleGenericWebhook(req.body);
		return res.status(result.status ? HttpStatus.OK : HttpStatus.BAD_REQUEST).json(result);
	} catch (err) {
		return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ status: false, message: 'Internal error' });
	}
};
