const parser = require('ua-parser-js');

const clickEventService = require('./service');

exports.callClickEvent = async (req, res) => {
	try {
		const ua = req.headers?.['user-agent'] ? parser(req.headers['user-agent']) : null;
		const ip = req.socket?.remoteAddress || null;

		const raw = req.body?.data;
		if (!raw) {
			return res.status(400).json({ status: false, message: 'data field required' });
		}

		const payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
		const { order_id, event, event_data, event_req, event_response } = payload;

		await clickEventService.log(order_id, event, event_data, event_req, event_response, ua, ip);
		res.status(200).send('Event logged');
	} catch (e) {
		res.status(500).json({ status: false, message: 'Failed to log event' });
	}
};
