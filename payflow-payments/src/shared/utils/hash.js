const crypto = require('crypto');


function generateHashFromPayload({ payload, secretKey }) {
	return crypto.createHmac('sha256', Buffer.from(secretKey, 'utf8')).update(payload, 'utf8').digest('hex');
}

module.exports = { generateHashFromPayload };
