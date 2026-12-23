const path = require('path');

const cookieParser = require('cookie-parser');
const cors = require('cors');
const express = require('express');
const hpp = require('hpp');

const config = require('./config.js');
const { createDocsRouter } = require('./docs/index.js');
const { apiErrorHandler, notFoundHandler } = require('./middleware/errorHandler.js');
const { centralizedLogger } = require('./middleware/logger.js');
const { apiRateLimiter } = require('./middleware/rateLimiter.js');
const securityHeaders = require('./middleware/securityHeader.js');
const activityLogRoute = require('./modules/activityLog/route.js');
const authRoute = require('./modules/auth/route.js');
const checkoutRoute = require('./modules/checkout/route.js');
const dashboardRoute = require('./modules/dashboard/route.js');
const gatewayRoute = require('./modules/gateway/route.js');
const healthRoute = require('./modules/health/route.js');
const ledgerRoute = require('./modules/ledger/route.js');
const merchantRoute = require('./modules/merchant/route.js');
const paymentApiRoute = require('./modules/payment/apiRoute.js');
const { registerGateways } = require('./modules/payment/gateways/RegisterGateways.js');
const paymentRoute = require('./modules/payment/route.js');
const paymentMethodRoute = require('./modules/paymentMethod/route.js');
const reconciliationRoute = require('./modules/reconciliation/route.js');
const refundApiRoute = require('./modules/refund/apiRoute.js');
const refundRoute = require('./modules/refund/route.js');
const routingRoute = require('./modules/routing/route.js');
const settlementRoute = require('./modules/settlement/route.js');
const statusCodeRoute = require('./modules/statusCode/route.js');
const userRoute = require('./modules/user/route.js');
const webhookInboundRoute = require('./modules/webhook/inboundRoute.js');
const webhookRoute = require('./modules/webhook/route.js');
const { registerJobs } = require('./shared/queue/RegisterJobs.js');

const app = express();
app.disable('x-powered-by');

// Behind a local reverse proxy req.ip is the forwarded client address.
app.set('trust proxy', 'loopback');

// Server-rendered pages: only the hosted checkout (payflow-server/views/checkout, EJS).
app.set('views', path.join(__dirname, '..', 'views'));
app.set('view engine', 'ejs');

// --- Startup registrations (no I/O) ---
registerGateways();
registerJobs();

// --- Body parsing ---
// `captureRawBody` keeps the exact bytes before JSON parsing: gateway callbacks are signed over
// the raw payload, and re-serialising req.body would not reproduce it byte for byte.
const captureRawBody = (req, _res, buffer) => {
	if (buffer?.length) {
		req.rawBody = buffer.toString('utf8');
	}
};

app.use(express.json({ limit: config.bodyLimit, verify: captureRawBody }));
app.use(express.urlencoded({ extended: true, limit: config.bodyLimit, verify: captureRawBody }));
app.use(cookieParser());

// --- HTTP parameter pollution ---
app.use(hpp());

// --- Security headers + CORS ---
app.use(securityHeaders);
app.use(
	cors({
		origin: config.corsOrigins,
		methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
		allowedHeaders: [
			'Content-Type',
			'Authorization',
			'X-Merchant-Id',
			'X-Merchant-Secret',
			'Idempotency-Key',
			'X-Request-Id',
		],
		exposedHeaders: ['X-Request-Id', 'Idempotent-Replayed', 'Retry-After'],
		maxAge: 600,
	})
);

// --- Request logging (assigns req.requestId) ---
app.use(centralizedLogger);

// --- Rate limiting ---
// After the logger, so a rejected request still leaves a request / response pair in the log.
app.use(apiRateLimiter);

// --- Routes ---

// Health + API documentation
app.use('/health', healthRoute);
app.use('/docs', createDocsRouter());

// Hosted checkout pages for the customer's browser (signed short-lived token; HTML, not JSON)
app.use('/checkout', checkoutRoute);

// Merchant-facing server API (X-Merchant-Id + X-Merchant-Secret; merchant context on req.merchant)
app.use('/api/v1/payments', paymentApiRoute);
app.use('/api/v1/refunds', refundApiRoute);

// Panel-facing API (JWT + role access check)
app.use('/core/auth', authRoute);
app.use('/core/merchants', merchantRoute);
app.use('/core/users', userRoute);
app.use('/core/activity-logs', activityLogRoute);
app.use('/core/gateways', gatewayRoute);
app.use('/core/routing', routingRoute);
app.use('/core/status-codes', statusCodeRoute);
app.use('/core/payment-methods', paymentMethodRoute);
app.use('/core/payments', paymentRoute);
app.use('/core/refunds', refundRoute);
app.use('/core/webhooks', webhookRoute);
app.use('/core/ledger', ledgerRoute);
app.use('/core/settlements', settlementRoute);
app.use('/core/reconciliation', reconciliationRoute);
app.use('/core/dashboard', dashboardRoute);

// Inbound gateway callbacks (Razorpay webhooks: /webhooks/razorpay)
app.use('/webhooks', webhookInboundRoute);

// --- 404 + error handling ---
app.use(notFoundHandler);
app.use(apiErrorHandler);

// Export only the app. Boot logic (database, job worker, listen) lives in index.js.
module.exports = app;
