const crypto = require('crypto');
const util = require('util');

const crypt = require('./crypt.js');

function paramsToString(params, mandatoryFlag, mandatoryParams = []) {
	let data = '';
	const tempKeys = Object.keys(params);
	tempKeys.sort((a, b) => a.localeCompare(b));
	tempKeys.forEach(function (key) {
		if (key !== 'CHECKSUMHASH') {
			if (params[key] === 'null') params[key] = '';
			if (!mandatoryFlag || mandatoryParams.indexOf(key) !== -1) {
				data += params[key] + '|';
			}
		}
	});
	return data;
}

function genchecksum(params, key, cb, mandatoryParams = []) {
	const data = paramsToString(params, false, mandatoryParams);
	crypt.gen_salt(4, function (err, salt) {
		if (err) {
			cb(err);
			return;
		}
		const sha256 = crypto
			.createHash('sha256')
			.update(data + salt)
			.digest('hex');
		const checkSum = sha256 + salt;
		const encrypted = crypt.encrypt(checkSum, key);
		cb(undefined, encrypted);
	});
}

function genchecksumbystring(params, key, cb) {
	crypt.gen_salt(4, function (err, salt) {
		if (err) {
			cb(err);
			return;
		}
		const sha256 = crypto
			.createHash('sha256')
			.update(params + '|' + salt)
			.digest('hex');
		const checkSum = sha256 + salt;
		const encrypted = crypt.encrypt(checkSum, key);
		const CHECKSUMHASH = encrypted;
		cb(undefined, CHECKSUMHASH);
	});
}

function verifychecksum(params, key, checksumhash, mandatoryParams = []) {
	const data = paramsToString(params, false, mandatoryParams);

	if (typeof checksumhash !== 'undefined') {
		checksumhash = checksumhash.replace('\n', '');
		checksumhash = checksumhash.replace('\r', '');
		const temp = decodeURIComponent(checksumhash);
		const checksum = crypt.decrypt(temp, key);
		const salt = checksum.substring(checksum.length - 4);
		const sha256 = checksum.substring(0, checksum.length - 4);
		const hash = crypto
			.createHash('sha256')
			.update(data + salt)
			.digest('hex');
		if (hash === sha256) {
			return true;
		} else {
			util.log('checksum is wrong');
			return false;
		}
	} else {
		util.log('checksum not found');
		return false;
	}
}

function verifychecksumbystring(params, key, checksumhash) {
	const checksum = crypt.decrypt(checksumhash, key);
	const salt = checksum.substring(checksum.length - 4);
	const sha256 = checksum.substring(0, checksum.length - 4);
	const hash = crypto
		.createHash('sha256')
		.update(params + '|' + salt)
		.digest('hex');
	if (hash === sha256) {
		return true;
	} else {
		util.log('checksum is wrong');
		return false;
	}
}

function genchecksumforrefund(params, key, cb, mandatoryParams = []) {
	const data = paramsToStringrefund(params, false, mandatoryParams);
	crypt.gen_salt(4, function (err, salt) {
		if (err) {
			cb(err);
			return;
		}
		const sha256 = crypto
			.createHash('sha256')
			.update(data + salt)
			.digest('hex');
		const checkSum = sha256 + salt;
		const encrypted = crypt.encrypt(checkSum, key);
		params.CHECKSUM = encodeURIComponent(encrypted);
		cb(undefined, params);
	});
}

function paramsToStringrefund(params, mandatoryFlag, mandatoryParams = []) {
	let data = '';
	const tempKeys = Object.keys(params);
	tempKeys.sort((a, b) => a.localeCompare(b));
	tempKeys.forEach(function (key) {
		const m = params[key].includes('|');
		if (m === true) {
			params[key] = '';
		}
		if (key !== 'CHECKSUMHASH') {
			if (params[key] === 'null') params[key] = '';
			if (!mandatoryFlag || mandatoryParams.indexOf(key) !== -1) {
				data += params[key] + '|';
			}
		}
	});
	return data;
}

module.exports.genchecksum = genchecksum;
module.exports.verifychecksum = verifychecksum;
module.exports.verifychecksumbystring = verifychecksumbystring;
module.exports.genchecksumbystring = genchecksumbystring;
module.exports.genchecksumforrefund = genchecksumforrefund;
