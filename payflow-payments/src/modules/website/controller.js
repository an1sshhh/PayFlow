// controllers/controller.js
const config = require('../../config.js');
const banks = require('../../database/models/banks');
const siteConfig = require('../../database/models/siteConfig.js');
const status_codes = require('../../database/models/statusCode.js');
const wallets = require('../../database/models/wallets.js');
const whitelabel = require('../../database/models/whitelabel.js');

// small helper to avoid repeating try/catch everywhere
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// PRIVATE helper
async function getWhitelabelData(req) {
	const resObj = {};
	const site = await siteConfig.findOne({}, { name: 1, desc: 1 });

	const fullUrl1 = req.protocol + '://' + req.get('host');

	const whitelabel_data = await whitelabel.find();
	let img_path_id = '';

	for (const wl of whitelabel_data) {
		if (wl.url === fullUrl1) {
			site.name = wl.app_name;
			site.desc = wl.app_name;
			img_path_id = wl._id;
			break;
		}
	}

	resObj.site = site;
	resObj.image_path = config.whitelabel_image_path + img_path_id;
	return resObj;
}

// Developer docs (views/v4). The site name comes from the white-label entry for
// this host, falling back to the global site config; it is resolved once per
// request by `loadDocsSite` (mounted on /docs, including the login page).
const DOCS_NAV = [
	{
		group: 'Getting started',
		items: [{ href: '/docs', label: 'Overview' }],
	},
	{
		group: 'Accept payments',
		items: [
			{ href: '/docs/intent', label: 'Payment Intent' },
			{ href: '/docs/payment_method_wise_integration', label: 'Seamless Integration' },
			{ href: '/docs/direct_intent', label: 'Direct Seamless Intent' },
			{ href: '/docs/tokenization', label: 'Card Tokenization' },
			{ href: '/docs/capture', label: 'Capture' },
		],
	},
	{
		group: 'After payment',
		items: [
			{ href: '/docs/status_check', label: 'Status Check' },
			{ href: '/docs/refund', label: 'Refund' },
			{ href: '/docs/webhook', label: 'Webhooks' },
		],
	},
	{
		group: 'Payouts',
		items: [{ href: '/docs/payout', label: 'Payout' }],
	},
	{
		group: 'Reports',
		items: [
			{ href: '/docs/custom_report', label: 'Custom Report' },
			{ href: '/docs/custom_refund_report', label: 'Custom Refund Report' },
		],
	},
	{
		group: 'Reference',
		items: [
			{ href: '/docs/response_codes', label: 'Response Codes' },
			{ href: '/docs/payment_methods', label: 'Payment Methods' },
		],
	},
];

const loadDocsSite = asyncHandler(async (req, res, next) => {
	const wl = await whitelabel.findOne({ url: req.headers.host }, { app_name: 1 });
	if (wl) {
		res.locals.docsSite = { name: wl.app_name };
		res.locals.docsWhitelabel = true;
	} else {
		res.locals.docsSite = (await siteConfig.findOne({}, { name: 1, desc: 1 })) || { name: 'PayFlow' };
	}
	next();
});

const renderDoc = (view, loadData) =>
	asyncHandler(async (req, res) => {
		const data = loadData ? await loadData() : {};
		res.render(`v4/${view}`, {
			site: res.locals.docsSite,
			nav: DOCS_NAV,
			currentPath: req.baseUrl + req.path.replace(/\/$/, ''),
			...data,
		});
	});

const loadPaymentMethods = async () => ({
	bank_data: await banks.find({ status: true }, { code: 1, name: 1 }),
	wallets_data: await wallets.find({ status: true }, { code: 1, name: 1 }),
});

module.exports = {
	home: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);

		res.render(config.site + '/index', {
			site: site_data.site || site,
			config: config.siteConfig,
			image_path: site_data.image_path,
		});
	}),

	about: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/about', {
			site: site_data.site || site,
			config: config.siteConfig,
			image_path: site_data.image_path,
		});
	}),

	privacyPolicy: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/policies', {
			site: site_data.site || site,
			config: config.siteConfig,
			image_path: site_data.image_path,
		});
	}),

	termsOfUse: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/tandc', {
			site: site_data.site || site,
			config: config.siteConfig,
			image_path: site_data.image_path,
		});
	}),

	services: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/services', {
			site: site_data.site || site,
			config: config.siteConfig,
			image_path: site_data.image_path,
		});
	}),

	features: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/features', {
			site: site_data.site || site,
			config: config.siteConfig,
			image_path: site_data.image_path,
		});
	}),

	contact: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/contact', {
			site: site_data.site || site,
			config: config.siteConfig,
			image_path: site_data.image_path,
		});
	}),

	loadDocsSite,

	docsIndex: renderDoc('index'),
	docsIntent: renderDoc('intent'),
	docsDirectIntent: renderDoc('direct_intent'),
	docsPayout: renderDoc('payout'),
	docsPMWise: renderDoc('payment_method'),
	docsWebhook: renderDoc('webhook'),
	docsStatusCheck: renderDoc('status_check'),
	docsResponseCodes: renderDoc('response_codes', async () => ({
		status_codes_data: await status_codes.find({ status: true }, { abbreviation: 1, message: 1 }),
	})),
	docsPaymentMethods: renderDoc('payment_methods', loadPaymentMethods),
	docsRefund: renderDoc('refund'),
	docsCapture: renderDoc('capture'),
	docsTokenization: renderDoc('tokenization'),
	docsCustomReport: renderDoc('custom_report'),
	docsCustomRefundReport: renderDoc('custom_refund_report'),

	docsNotFound: (req, res) =>
		res.status(404).render('v4/not_found', { site: res.locals.docsSite, nav: DOCS_NAV, currentPath: '' }),

	payflowPg: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/payflow-payment-gateway', {
			site: site_data.site || site,
			image_path: site_data.image_path,
		});
	}),

	checkoutApis: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/checkout-apis', {
			site: site_data.site || site,
			image_path: site_data.image_path,
		});
	}),

	hostedCheckoutPage: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/hosted-checkout-page', {
			site: site_data.site || site,
			image_path: site_data.image_path,
		});
	}),

	paymentLink: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/payment-link', {
			site: site_data.site || site,
			image_path: site_data.image_path,
		});
	}),

	support: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/support', {
			site: site_data.site || site,
			image_path: site_data.image_path,
		});
	}),

	payflowOne: asyncHandler(async (req, res) => {
		const site = await siteConfig.findOne({}, { name: 1, desc: 1 });
		const site_data = await getWhitelabelData(req);
		res.render(config.site + '/payflow-one', {
			site: site_data.site || site,
			image_path: site_data.image_path,
		});
	}),
};
