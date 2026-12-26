const bank = require('../../database/models/banks.js');
const merchant = require('../../database/models/merchant');
const siteConfig = require('../../database/models/siteConfig.js');
const wallets = require('../../database/models/wallets.js');
const whitelabel = require('../../database/models/whitelabel.js');

module.exports.readLogoimage = async function (req, res) {
	const wl = await whitelabel.findOne({ url: req.headers.host });
	if (wl) {
		if (wl.logo) {
			res.writeHead(200, { 'Content-Type': wl.logo.contentType });
			res.end(wl.logo.data, 'binary');
		} else {
			res.send('');
		}
	} else {
		const file = await siteConfig.findOne();
		if (file?.logo) {
			res.writeHead(200, { 'Content-Type': file.logo.contentType });
			res.end(file.logo.data, 'binary');
		} else {
			res.send('');
		}
	}
};
module.exports.readFeviconimage = async function (req, res) {
	const wl = await whitelabel.findOne({ url: req.headers.host });
	if (wl) {
		if (wl.logo) {
			res.writeHead(200, { 'Content-Type': wl.logo.contentType });
			res.end(wl.logo.data, 'binary');
		} else {
			res.send('');
		}
	} else {
		const file = await siteConfig.findOne();
		if (file?.fevicon) {
			res.writeHead(200, { 'Content-Type': file.fevicon.contentType });
			res.end(file.fevicon.data, 'binary');
		} else {
			res.send('');
		}
	}
};

module.exports.readMerchantLogo = async function (req, res) {
	const merchant_logo = await merchant.findById(req.params.id, { merchant_logo: 1, name: 1 });
	if (merchant_logo?.merchant_logo?.contentType) {
		res.writeHead(200, { 'Content-Type': merchant_logo.merchant_logo.contentType });
		res.end(merchant_logo.merchant_logo.data, 'binary');
	} else {
		res.send('');
	}
};

module.exports.readimageFromDB = async function (req, res) {
	try {
		let model = null;
		if (req.params.model === 'wallets') {
			model = wallets;
		} else if (req.params.model === 'banks') {
			model = bank;
		} else {
			model = require('../../database/models/' + req.params.model);
		}

		const fileinfo = await model.findOne(
			{ code: { $regex: new RegExp('^' + req.params.id + '$', 'i') } },
			{ [req.params.name]: 1 }
		);
		if (fileinfo) {
			res.writeHead(200, { 'Content-Type': fileinfo[req.params.name].contentType });
			res.end(fileinfo[req.params.name].data, 'binary');
		} else {
			res.send('No Data Found');
		}
	} catch (e) {
		console.log('error', e);
		res.send('');
	}
};
