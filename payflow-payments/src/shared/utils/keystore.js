let crypto = require('crypto');

const ENC_KEY = process.env.SECRET_KEY; // set random encryption key
const IV = process.env.IV; // set random initialisation vector
const encrypt = (val) => {
	let cipher = crypto.createCipheriv('aes-256-cbc', ENC_KEY, IV); //NOSONAR
	let encrypted = cipher.update(val, 'utf8', 'base64');
	encrypted += cipher.final('base64');
	return encrypted;
};

module.exports.decrypt = function (encrypted) {
	let decipher = crypto.createDecipheriv('aes-256-cbc', process.env.SECRET_KEY, process.env.IV);
	let decrypted = decipher.update(encrypted, 'base64', 'utf8');
	return decrypted + decipher.final('utf8');
};
module.exports.encrypt = encrypt; // <-- Add this line to export encrypt
