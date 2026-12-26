const net = require('net');
const path = require('path');

const dotenv = require('dotenv');

// Single place where the environment is read. Everything else requires this file.
dotenv.config({ quiet: true });

const str = (name, fallback) => {
	const value = process.env[name];
	return value === undefined || value === '' ? fallback : value;
};

const int = (name, fallback) => {
	const value = Number.parseInt(process.env[name] ?? '', 10);
	return Number.isFinite(value) ? value : fallback;
};

const bool = (name, fallback) => {
	const value = process.env[name];
	if (value === undefined || value === '') return fallback;
	return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
};

const list = (name, fallback) =>
	str(name, fallback)
		.split(',')
		.map((item) => item.trim())
		.filter(Boolean);

/** A setting that must be a whole number of at least 1: anything else stops the start. */
const positiveInt = (name, fallback) => {
	const value = str(name, String(fallback)).trim();
	if (!/^[1-9]\d{0,8}$/.test(value)) {
		throw new Error(`PayFlow refuses to start: ${name} must be a whole number of at least 1.`);
	}
	return Number(value);
};

// Address ranges Express knows by name (see "trust proxy" in its documentation).
const PROXY_RANGE_NAMES = Object.freeze(['loopback', 'linklocal', 'uniquelocal']);

/** @returns {boolean} true for an IP address or a CIDR range; a /0 range (everybody) is not accepted */
const isProxyAddress = (value) => {
	const [address, prefix, ...rest] = value.split('/');
	const version = address.includes('%') ? 0 : net.isIP(address);
	if (version === 0 || rest.length > 0) return false;
	if (prefix === undefined) return true;
	return /^[1-9]\d{0,2}$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128);
};

/**
 * TRUST_PROXY: the proxies whose X-Forwarded-For is believed, as range names, IP addresses or CIDR
 * ranges. `true` and hop counts are refused: with them any caller could choose its own req.ip, which
 * the rate limits and the merchants' IP whitelists rely on.
 */
const trustedProxies = () => {
	const proxies = list('TRUST_PROXY', 'loopback');
	const invalid = proxies.filter((item) => !PROXY_RANGE_NAMES.includes(item) && !isProxyAddress(item));
	if (proxies.length === 0 || invalid.length > 0) {
		throw new Error(
			`PayFlow refuses to start: TRUST_PROXY must be a comma separated list of ${PROXY_RANGE_NAMES.join(', ')}, ` +
				`IP addresses or CIDR ranges${invalid.length > 0 ? ` (not accepted: ${invalid.join(', ')})` : ''}.`
		);
	}
	return proxies;
};

// Development conveniences (public default secrets, http / private webhook targets, the dev sink,
// error details in 500s) are opt-in: only NODE_ENV=development or test get them. An unset or any
// other NODE_ENV runs with production strictness.
const RELAXED_ENVIRONMENTS = Object.freeze(['development', 'test']);
const environment = str('NODE_ENV', 'production');
const isTest = environment === 'test';
const isProd = !RELAXED_ENVIRONMENTS.includes(environment);

const config = {
	appName: 'payflow-server',
	environment,
	isProd,
	isTest,
	isDev: !isProd && !isTest,

	port: int('PORT', 4000),
	appUrl: str('APP_URL', 'http://localhost:4000'),
	// Base URL customers' browsers reach PayFlow on (the hosted checkout page lives at
	// <publicBaseUrl>/checkout/<paymentId>). Defaults to APP_URL.
	publicBaseUrl: str('PUBLIC_BASE_URL', str('APP_URL', 'http://localhost:4000')).replace(/\/+$/, ''),
	corsOrigins: list('CORS_ORIGINS', 'http://localhost:4200'),
	bodyLimit: '100kb',
	trustProxy: trustedProxies(),

	db: {
		uri: str('MONGODB_URI', 'mongodb://127.0.0.1:27017/payflow?replicaSet=rs0'),
		maxPoolSize: int('DB_MAX_POOL_SIZE', 50),
		// Under NODE_ENV=test only databases with this prefix may be opened or dropped.
		testDbPrefix: 'payflow_test_',
	},

	logging: {
		directory: path.resolve(str('LOG_DIR', './logs')),
		fileName: str('LOG_FILE_NAME', 'payflow-server'),
		level: str('LOG_LEVEL', 'info'),
		console: bool('LOG_CONSOLE', !isProd),
		maxFiles: str('LOG_MAX_FILES', '14d'),
		// No files are written while tests run.
		enabledLoggers: isTest ? [] : ['winston'],
	},

	jwt: {
		issuer: 'payflow',
		accessSecret: str('JWT_ACCESS_SECRET', 'dev-access-secret-change-me-0123456789abcdef'),
		refreshSecret: str('JWT_REFRESH_SECRET', 'dev-refresh-secret-change-me-0123456789abcde'),
		accessTtlSec: int('JWT_ACCESS_TTL_SEC', 3600),
		refreshTtlSec: int('JWT_REFRESH_TTL_SEC', 604800),
	},
	bcryptRounds: int('BCRYPT_ROUNDS', 10),

	idempotency: {
		ttlMs: int('IDEMPOTENCY_TTL_HOURS', 24) * 60 * 60 * 1000,
		lockMs: int('IDEMPOTENCY_LOCK_MS', 60000),
	},

	jobs: {
		enabled: bool('JOBS_ENABLED', true),
		pollMs: int('JOBS_POLL_MS', 500),
		concurrency: int('JOBS_CONCURRENCY', 5),
		leaseMs: int('JOBS_LEASE_MS', 30000),
		completedRetentionMs: 24 * 60 * 60 * 1000,
		deadRetentionMs: 7 * 24 * 60 * 60 * 1000,
	},

	locks: {
		defaultTtlMs: int('LOCK_DEFAULT_TTL_MS', 10000),
	},

	webhooks: {
		maxAttempts: int('WEBHOOK_MAX_ATTEMPTS', 14),
		retryBaseMs: int('WEBHOOK_RETRY_BASE_MS', 5000),
		retryMaxMs: int('WEBHOOK_RETRY_MAX_MS', 3600000),
		timeoutMs: int('WEBHOOK_TIMEOUT_MS', 5000),
		maxEndpointsPerMerchant: 10,
		// Accept http and loopback / private hosts as webhook targets (localhost receivers, dev sink).
		allowInsecureTargets: bool('WEBHOOK_ALLOW_INSECURE_TARGETS', !isProd),
	},

	gateways: {
		timeoutMs: int('GATEWAY_TIMEOUT_MS', 3000),
		healthCheckIntervalMs: int('HEALTH_CHECK_INTERVAL_MS', 15000),
		circuit: {
			failureThreshold: int('CB_FAILURE_THRESHOLD', 5),
			openMs: int('CB_OPEN_MS', 30000),
		},
		metricBucketMs: 60 * 1000,
		metricRetentionMs: 7 * 24 * 60 * 60 * 1000,
	},

	// The per-request `simulate` hint is only understood by the simulated gateways of the test
	// suite (tests/fixtures/simulatedGateway). Real acquirers ignore it. Stored on payments only
	// when this is true (default: under NODE_ENV=test).
	simulator: {
		allowHints: bool('SIMULATOR_ALLOW_HINTS', isTest),
	},

	// The one real acquirer PayFlow ships: Razorpay, TEST mode only (docs/ACQUIRERS.md).
	// Payments never use these keys: every merchant's payments go through that merchant's OWN
	// Razorpay account (its acquirer entry). The optional platform keys here (never logged) serve
	// the health probe and `npm run seed`, which gives the
	// demo merchant its Razorpay entry from them. allowLive also guards merchants' keys.
	razorpay: {
		keyId: str('RAZORPAY_KEY_ID', ''),
		keySecret: str('RAZORPAY_KEY_SECRET', ''),
		mode: str('RAZORPAY_MODE', 'test').toLowerCase(),
		// Live keys (rzp_live_...) or RAZORPAY_MODE=live are refused unless this is set explicitly.
		allowLive: bool('RAZORPAY_ALLOW_LIVE', false),
		// Base of the Razorpay REST API. Only a proxy needs another value; the test suite points it at a
		// closed local port so that no stray call can ever reach Razorpay.
		allowedBaseUrls: list('RAZORPAY_ALLOWED_BASE_URLS', ''),
		apiBaseUrl: str('RAZORPAY_API_BASE_URL', 'https://api.razorpay.com/v1').replace(/\/+$/, ''),
		checkoutScriptUrl: 'https://checkout.razorpay.com/v1/checkout.js',
		// Timeout of ONE HTTP request to Razorpay; an operation makes at most a few of them.
		requestTimeoutMs: int('RAZORPAY_TIMEOUT_MS', 8000),
		// Retries of idempotent requests (GET, and POST /refund with X-Refund-Idempotency) after a
		// network error, 429 or 5xx.
		maxRetries: int('RAZORPAY_MAX_RETRIES', 2),
		retryBaseMs: int('RAZORPAY_RETRY_BASE_MS', 300),
		// Name shown in the Razorpay Checkout modal.
		displayName: str('RAZORPAY_DISPLAY_NAME', 'PayFlow'),
	},

	// Hosted checkout page (GET /checkout/:paymentId): links carry a short-lived signed token.
	checkout: {
		tokenSecret: str('CHECKOUT_TOKEN_SECRET', 'dev-checkout-token-secret-change-me-0123456789'),
		tokenTtlSec: int('CHECKOUT_TOKEN_TTL_SEC', 900),
	},

	routing: {
		windowMinutes: int('ROUTING_WINDOW_MINUTES', 60),
		minSamples: int('ROUTING_MIN_SAMPLES', 10),
		priorSuccessRate: 0.9,
		degradedBelowSuccessRate: 0.7,
	},

	payments: {
		maxAttempts: int('PAYMENT_MAX_ATTEMPTS', 3),
		pendingPollMs: int('PAYMENT_PENDING_POLL_MS', 5000),
		pendingMaxAgeMs: int('PAYMENT_PENDING_MAX_AGE_MS', 900000),
		stuckAfterMs: int('PAYMENT_STUCK_AFTER_MS', 120000),
		// payment.sweep_authorized: an AUTHORIZED payment older than this is checked with its acquirer
		// (an authorization released without a capture -> CANCELLED), then at most every recheck.
		authorizedCheckAfterMs: int('PAYMENT_AUTHORIZED_CHECK_AFTER_MS', 3600000),
		authorizedRecheckMs: int('PAYMENT_AUTHORIZED_RECHECK_MS', 3600000),
		lockTtlMs: 15000,
		lockWaitMs: 5000,
	},

	platform: {
		defaultFeeBps: int('PLATFORM_FEE_BPS_DEFAULT', 25),
	},

	apiKeys: {
		lastUsedThrottleMs: 60 * 1000,
	},

	rateLimit: {
		enabled: !isTest,
		windowMs: int('RATE_LIMIT_WINDOW_MS', 60000),
		max: int('RATE_LIMIT_MAX', 600),
		// Merchant API requests per merchant, from any number of IP addresses.
		merchantMax: positiveInt('RATE_LIMIT_MERCHANT_MAX', 1200),
		authMax: int('AUTH_RATE_LIMIT_MAX', 20),
		// Failed sign-ins per account (normalized email), from any number of IP addresses.
		authAccountMax: int('AUTH_ACCOUNT_RATE_LIMIT_MAX', 10),
		authAccountWindowMs: int('AUTH_ACCOUNT_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000),
	},

	health: {
		diskUsageThreshold: 95,
	},
};

/* ------------------------------------------------------------ production secrets */

const MIN_SECRET_LENGTH = 32;
// Values that are public (hard-coded defaults, .env.example placeholders): never a real secret.
const PUBLIC_SECRET_MARKERS = Object.freeze(['change-me', 'change_me', 'changeme']);

/**
 * Signing secrets that must be real in production: missing, a public default / placeholder, shorter
 * than MIN_SECRET_LENGTH or shared between access and refresh tokens is refused.
 * @returns {string[]} one line per problem (names only, never a value)
 */
function insecureSecrets() {
	const secrets = [
		['JWT_ACCESS_SECRET', process.env.JWT_ACCESS_SECRET],
		['JWT_REFRESH_SECRET', process.env.JWT_REFRESH_SECRET],
		['CHECKOUT_TOKEN_SECRET', process.env.CHECKOUT_TOKEN_SECRET],
	];
	const problems = [];
	for (const [name, value] of secrets) {
		if (value === undefined || value.trim() === '') problems.push(`${name} is not set`);
		else if (PUBLIC_SECRET_MARKERS.some((marker) => value.toLowerCase().includes(marker)))
			problems.push(`${name} is a public placeholder`);
		else if (value.length < MIN_SECRET_LENGTH) problems.push(`${name} is shorter than ${MIN_SECRET_LENGTH} characters`);
	}
	if (process.env.JWT_ACCESS_SECRET && process.env.JWT_ACCESS_SECRET === process.env.JWT_REFRESH_SECRET) {
		problems.push('JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET');
	}
	return problems;
}

if (isProd) {
	const problems = insecureSecrets();
	if (problems.length > 0) {
		// Fail fast: never serve with signing secrets anybody can know.
		throw new Error(
			`PayFlow refuses to start with NODE_ENV=${environment}: ${problems.join('; ')}. ` +
				`Set each to at least ${MIN_SECRET_LENGTH} random characters (e.g. openssl rand -hex 32).`
		);
	}
}

/* ------------------------------------------------- gateway credentials master key */

const GATEWAY_KEY_BYTES = 32;
const GENERATE_GATEWAY_KEY = `node -e "console.log(require('crypto').randomBytes(${GATEWAY_KEY_BYTES}).toString('base64'))"`;

/**
 * GATEWAY_CREDENTIALS_KEY: the AES-256-GCM master key that encrypts each merchant's acquirer
 * credentials and the copy of its API secret at rest (src/shared/utils/secretBox.js). Required in every environment: without it
 * no merchant can use a gateway, so the API refuses to start rather than boot half-working.
 * The error names the setting, never its value.
 * @returns {Buffer} 32 bytes
 */
function gatewayCredentialsKey() {
	const value = (process.env.GATEWAY_CREDENTIALS_KEY ?? '').trim();
	if (value === '') {
		throw new Error(
			"PayFlow refuses to start: GATEWAY_CREDENTIALS_KEY is not set. It encrypts the merchants' gateway " +
				`credentials. Generate one with: ${GENERATE_GATEWAY_KEY}`
		);
	}
	const key = Buffer.from(value, 'base64');
	// Buffer.from ignores characters outside the alphabet: re-encoding proves the value was base64.
	if (key.length !== GATEWAY_KEY_BYTES || key.toString('base64') !== value) {
		throw new Error(
			`PayFlow refuses to start: GATEWAY_CREDENTIALS_KEY must be ${GATEWAY_KEY_BYTES} bytes, base64 encoded. ` +
				`Generate one with: ${GENERATE_GATEWAY_KEY}`
		);
	}
	return key;
}

// The key is not enumerable: serializing or logging the config never carries it.
config.gatewayCredentials = Object.defineProperty({}, 'key', {
	value: gatewayCredentialsKey(),
	enumerable: false,
	writable: false,
	configurable: false,
});

Object.defineProperty(config, 'superAdmin', {
	value: { email: str('SUPER_EMAIL', ''), password: str('SUPER_PASS', '') },
});

module.exports = config;
