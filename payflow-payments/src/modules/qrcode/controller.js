const qrService = require('./service');

exports.renderQrView = async (req, res, next) => {
	try {
		if (!req.query.pa) return res.status(400).send('Invalid Request');

		const payload = await qrService.prepareQrView(req.query);
		return res.render('core/qrview', payload);
	} catch (err) {
		next(err);
	}
};

// Keep the same signature you used earlier
exports.generateQRCode = async (qr_name, qr_code, order) => {
	return qrService.generateQRCode(qr_name, qr_code, order);
};
