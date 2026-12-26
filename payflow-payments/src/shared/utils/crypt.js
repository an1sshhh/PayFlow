const { dataEncrypt, dataDecrypt } = require('./crypto');

module.exports.resEncrypt = (req, res, next) => {
	try {
		const secret_key = req.headers.mid;
		let oldSend = res.send;
		res.send = function (data) {
			arguments[0] = dataEncrypt({ data: arguments[0] }, secret_key);
			oldSend.apply(res, arguments);
		};
		next();
	} catch (err) {
		console.log('resEncrypt====>', err);
		res.sendStatus(500);
	}
};

module.exports.reqDecrypt = (req, res, next) => {
	try {
		const secret_key = req.headers.mid;
		const decryptData = req.body ? req.body.data : '';
		req.body = decryptData ? dataDecrypt(decryptData, secret_key) : {};
		next();
	} catch (err) {
		console.log('reqDecrypt====>', err);
		res.sendStatus(500);
	}
};
