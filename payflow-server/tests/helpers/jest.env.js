// Runs in every Jest worker BEFORE the first test file (and therefore before src/config.js) is
// loaded. dotenv never overrides variables that are already set, so these win over .env.
process.env.NODE_ENV = 'test';
process.env.SUPER_EMAIL = 'root@example.test';
process.env.SUPER_PASS = 'TestOnly#42';

// Base URI of the test databases. createTestDb() swaps the database name for a unique
// `payflow_test_<file>_<random>` one; the dev database "payflow" is never opened under test.
process.env.MONGODB_URI =
	process.env.PAYFLOW_TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/payflow_test_base?replicaSet=rs0';

process.env.JWT_ACCESS_SECRET = 'test-access-secret-0123456789abcdef0123456789';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-0123456789abcdef012345678';
process.env.BCRYPT_ROUNDS = '4'; // fast password hashing
process.env.JOBS_ENABLED = 'false'; // the worker loop never runs by itself: use queue.runUntilIdle()
process.env.SIMULATOR_ALLOW_HINTS = 'true';
process.env.WEBHOOK_RETRY_BASE_MS = '50';
process.env.WEBHOOK_TIMEOUT_MS = '1000';
process.env.PAYMENT_PENDING_POLL_MS = '50';
process.env.GATEWAY_CALLBACK_SECRET = 'gwsec_test_0123456789abcdef0123456789';
// Master key of the encrypted merchant gateway credentials (32 bytes, base64). Fixed and public:
// it only ever encrypts throwaway test credentials.
process.env.GATEWAY_CREDENTIALS_KEY = 'cGF5Zmxvdy10ZXN0LWdhdGV3YXktY3JlZHMta2V5MDE=';

// Tests never talk to Razorpay. The keys the owner puts in .env must not leak into the suite:
// an empty value counts as "set", so dotenv leaves them empty and the registered Razorpay client
// is "not configured". Razorpay tests build their own client on the in-memory mock
// (tests/fixtures/razorpayMock) with throwaway test credentials.
process.env.RAZORPAY_KEY_ID = '';
process.env.RAZORPAY_KEY_SECRET = '';
process.env.RAZORPAY_WEBHOOK_SECRET = '';
process.env.RAZORPAY_MODE = 'test';
process.env.RAZORPAY_ALLOW_LIVE = 'false';
// Merchants of the factories hold the mock's Razorpay account. A Razorpay call made without
// registerRazorpayMock() (the app's own client) goes to a closed local port and fails as
// "unreachable" - it never reaches Razorpay.
process.env.RAZORPAY_ALLOWED_BASE_URLS = '';
process.env.RAZORPAY_API_BASE_URL = 'http://127.0.0.1:9/v1';
process.env.PUBLIC_BASE_URL = 'http://localhost:4000';
process.env.CHECKOUT_TOKEN_SECRET = 'test-checkout-token-secret-0123456789abcdef';
