const fs = require('fs');
const path = require('path');

const ejs = require('ejs');
const express = require('express');
const hpp = require('hpp');

const { apiErrorHandler } = require('./core/ApiResponse.js');
const { centralizedLogger } = require('./middleware/logger.js');
const { apiRateLimiter } = require('./middleware/rateLimiter.js');
const { restrictEndpoints } = require('./middleware/restrictEndpoints.js');
const securityHeaders = require('./middleware/securityHeader.js');
const checkoutRoute = require('./modules/checkout/route.js');
const healthRoute = require('./modules/health/route.js');
const orderRoute = require('./modules/order/route.js');
const { registerAcquirers } = require('./modules/payment/acquirers/RegisterAcquirers.js');
const paymentRoute = require('./modules/payment/route.js');
const payoutRoute = require('./modules/payout/route.js');
const reportRoute = require('./modules/report/route.js');
const siteconfigRoute = require('./modules/siteconfig/route.js');
const testRoute = require('./modules/test/route.js');
const webPageRoute = require('./modules/webpage/route.js');
const webSiteRoute = require('./modules/website/routes.js');

const app = express();
app.disable('x-powered-by');

// Configure trust proxy
app.set('trust proxy', true);

registerAcquirers();

console.log = function () {};

// Body parsers.
//
// `captureRawBody` stashes the exact bytes before JSON/urlencoded parsing.
// Acquirer webhooks are signed over the raw payload (HMAC of `timestamp +
// rawBody`, `rawBody + secret`, and so on), and re-serialising req.body does not
// reproduce it byte-for-byte — key order and separators differ — so signature
// verification is impossible without this.
const captureRawBody = (req, _res, buf) => {
	if (buf?.length) {
		req.rawBody = buf.toString('utf8');
	}
};

app.use(express.json({ limit: '20kb', verify: captureRawBody }));
app.use(
	express.urlencoded({
		extended: true,
		limit: '20kb',
		verify: captureRawBody,
	})
);

app.use(
	hpp({
		// Optionally whitelist parameters that are allowed to appear multiple times
		// whitelist: [ 'filter' ]
	})
);

// --- Security Headers ---
app.use(securityHeaders);

// --- Request Logging ---
app.use(centralizedLogger);

// --- Environment-based API Restriction ---
// Blocks `restrictedEndpoints` (config.js) with a 404 when NODE_ENV is not a
// known non-prod environment (missing NODE_ENV counts as PROD). Mounted after
// `centralizedLogger` so blocked attempts are still logged, and before every
// router so nothing can be reached first.
app.use(restrictEndpoints);

// --- Rate Limiting ---
// 200 req/sec per client IP across every route; breaches get a 429 through the
// standard error envelope. Mounted after `centralizedLogger` so the rejection
// is still captured as a req/res pair in Kibana.
app.use(apiRateLimiter);

// --- Static Files & View Engine ---
// Set EJS as templating engine
app.set('view engine', 'ejs');
app.engine('ejs', ejs.renderFile);

let viewsPath;
let publicPath;

const multilineEnvKeyPattern = /^[A-Z][A-Z0-9_]*=/;

const normalizeEnvValue = (value) => {
	if (typeof value !== 'string') {
		return undefined;
	}

	const trimmedValue = value.trim();
	if (!trimmedValue) {
		return undefined;
	}

	const unwrappedValue =
		(trimmedValue.startsWith('"') && trimmedValue.endsWith('"')) ||
		(trimmedValue.startsWith("'") && trimmedValue.endsWith("'"))
			? trimmedValue.slice(1, -1)
			: trimmedValue;

	return unwrappedValue
		.replace(/\\r\\n/g, '\n')
		.replace(/\\n/g, '\n')
		.replace(/\r\n/g, '\n');
};

const getEnvValueFromFile = (key) => {
	const envFilePath = path.join(process.cwd(), '.env');
	if (!fs.existsSync(envFilePath)) {
		return undefined;
	}

	const envFileLines = fs.readFileSync(envFilePath, 'utf8').split(/\r?\n/);
	const keyPrefix = `${key}=`;
	let collectedLines;

	for (const line of envFileLines) {
		if (!collectedLines) {
			if (line.startsWith(keyPrefix)) {
				collectedLines = [line.slice(keyPrefix.length)];
			}
			continue;
		}

		if (!line || line.startsWith('#') || multilineEnvKeyPattern.test(line)) {
			break;
		}

		collectedLines.push(line);
	}

	if (!collectedLines) {
		return undefined;
	}

	return {
		firstLineValue: normalizeEnvValue(collectedLines[0]),
		fullValue: normalizeEnvValue(collectedLines.join('\n')),
	};
};

const getEnvValue = (key) => {
	const runtimeValue = normalizeEnvValue(process.env[key]);
	const fileEnvValue = getEnvValueFromFile(key);
	const fileValue = fileEnvValue?.fullValue;

	if (runtimeValue && fileValue) {
		return runtimeValue === fileEnvValue.firstLineValue && runtimeValue !== fileValue ? fileValue : runtimeValue;
	}

	return runtimeValue || fileValue;
};

// Path if app.js is in the root (e.g., build structure)
const buildViewsPath = path.join(__dirname, 'views');
const buildPublicPath = path.join(__dirname, 'public');

// Path if app.js is in a subdirectory like 'src' (e.g., dev structure)
const devViewsPath = path.join(__dirname, '..', 'views');
const devPublicPath = path.join(__dirname, '..', 'public');

if (fs.existsSync(buildViewsPath) && fs.existsSync(buildPublicPath)) {
	viewsPath = buildViewsPath;
	publicPath = buildPublicPath;
} else if (fs.existsSync(devViewsPath) && fs.existsSync(devPublicPath)) {
	viewsPath = devViewsPath;
	publicPath = devPublicPath;
} else {
	console.error(
		'Could not determine paths for views and public directories. Defaulting to build paths as a precaution.'
	);
	viewsPath = buildViewsPath;
	publicPath = buildPublicPath;
}

// Serve Apple Pay domain association file from a single environment variable:
//   APPLE_PAY_DOMAIN_ASSOCIATION
app.get('/.well-known/apple-developer-merchantid-domain-association.txt', (req, res) => {
	const fileContent = getEnvValue('APPLE_PAY_DOMAIN_ASSOCIATION');
	if (!fileContent) {
		return res
			.status(500)
			.type('text/plain')
			.send('Apple Pay domain association content is not configured in environment variables');
	}

	const fileBuffer = Buffer.from(fileContent, 'utf8');

	res.status(200);
	res.setHeader('Content-Type', 'text/plain');
	res.setHeader('Content-Length', fileBuffer.length);
	res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
	res.setHeader('Pragma', 'no-cache');
	res.setHeader('Expires', '0');
	res.setHeader('Surrogate-Control', 'no-store');
	res.end(fileBuffer);
});

app.use(express.static(publicPath));
app.set('views', viewsPath);

// --- Routes ---

//website routes
app.use('/', webSiteRoute);

//api routes
app.use('/webpage', webPageRoute);
app.use('/test', testRoute);
app.use('/health', healthRoute);

app.use('/api', orderRoute);
app.use('/api', reportRoute);
app.use('/api', checkoutRoute);
app.use('/core', paymentRoute);
app.use('/assets', siteconfigRoute);
app.use('/payoutapi', payoutRoute);

// --- Error Handling ---
app.use(apiErrorHandler);

// Export only app. Initialization logic will be in server.js
module.exports = app;
