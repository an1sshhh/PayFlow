// app.js

const express = require('express');
const bodyParser = require('body-parser');
const mongoose = require('mongoose');
const rateLimit = require('express-rate-limit');
const baseRouter = require('./routes/base_routes');
const authRouter = require('./routes/auth');
const acquirerRouter = require('./routes/acquirer');
const merchantRouter = require('./routes/merchant');
const resellerRouter = require('./routes/reseller');
const usermanagementRouter = require('./routes/user_management');
const couponmgmtRouter = require('./routes/coupon_management');
const misConfigRouter = require('./routes/mis-config');
const { exec } = require("child_process");
const { centralizedLogger } = require('./middleware/logger.js');
// DB migration endpoints disabled — re-enable by restoring this require and the app.use below.
// const dbMigrationRoute = require('./db-migration/route.js');

// Import rate limiters
const { apiRateLimiter, uploadRateLimiter } = require('./middleware/rateLimiter');

// Import session validator
const validateSession = require('./middleware/sessionValidator');
const activityAudit = require('./middleware/activityAudit');





const merchantRoutesRouter = require('./routes/merchant_routes');
const merchantRolesRouter = require('./routes/merchant_roles');
const merchantPgpDecryptionRouter = require('./routes/merchant_pgp_decryption');
const adminMenuRouter = require('./routes/admin_menu');
const ga4MastersRouter = require('./routes/ga4-masters');
const fraudPreventionRouter = require('./routes/fraud-prevention');
const ticketRouter = require('./routes/tickets');
const emailConfigRouter = require('./routes/emailConfigRoutes');
const reportsRouter = require('./reports-server/routes/reports.routes');
const reportTemplateRouter = require('./reports-server/routes/report-template.routes');
const reportScheduler = require('./reports-server/scheduler/report-scheduler');
const { seedReportConfigs, seedReportTemplates } = require('./reports-server/services/seed.service');
const cors = require('cors');
const fileUpload = require('express-fileupload');
const path = require("path");
const fs = require("fs")
let uuid = require('uuid');
const config = require("./config.js");
const ejs = require("ejs");
const expressdata = require('express');
const cookieParser = require("cookie-parser");
const sessions = require('express-session');

// Import global response and error handlers
const { responseMiddleware } = require('./middleware/responseHandler');
const { globalErrorHandler, notFoundHandler } = require('./middleware/errorHandler');

// Import scheduler module
const { initScheduler, schedulerRouter } = require('./modules/scheduler');
console.log = function () {};

const app = express(); // NOSONAR
// Authenticate our calls to the email service (x-internal-token).
require('./utils/emailServiceAuth').installEmailServiceAuth();

// ELB health probe. Registered BEFORE the logger / CORS / session / helmet /
// body-parser stack on purpose: the probe must stay cheap and must not create a
// session per request, so it answers as soon as the event loop is free instead
// of queueing behind the middleware chain. The disk-usage gate itself is
// unchanged (see services/healthCheck.service.js).
const healthCheckService = require('./services/healthCheck.service');

app.get('/health', async (_req, res, _next) => {
    try {
        const health = await healthCheckService.getHealthStatus();
        const statusCode = health.status === 'healthy' ? 200 : 500;
        res.status(statusCode).json(health);
    } catch (error) {
        res.status(500).json({
            timestamp:   new Date().toISOString(),
            status:      'unhealthy',
            error:       error.message,
        });
    }
});

// gzip the public Angular build only (JS/CSS bundles, index.html). API and other
// dynamic responses are NOT compressed: they can carry tokens/session data next
// to user input, which is what BREACH-style length attacks need.
const compression = require('compression');
// Case-insensitive because Express routing is (/API/... still reaches the API).
const UNCOMPRESSED_PATHS = /^\/(api|db-migrations|health|demo)(\/|$)/i;
app.use(compression({
    filter: (req, res) => !UNCOMPRESSED_PATHS.test(req.path) && compression.filter(req, res)
}));

app.disable('x-powered-by'); // disables Express from setting it
app.use((req, res, next) => {
    res.removeHeader('X-Powered-By'); // ensures it’s not present even if added elsewhere
    next();
});
const setTZ = require("set-tz");
setTZ('Asia/Calcutta')
const permissionsPolicy = require("permissions-policy");
app.use(centralizedLogger);

const mongoDB = config.mongoDB;
const helmet = require("helmet")
mongoose.connect(mongoDB);
mongoose.Promise = global.Promise;


const db = mongoose.connection;
db.on('error', console.error.bind(console, 'MongoDB connection error:'));

// Process-level safety nets: without these, any unhandled error/rejection
// anywhere in the app (e.g. a background repoconrt job) kills the whole Node
// process, taking down every in-flight request with it. Log and keep running
// instead of crashing — the offending request/job fails, the server survives.
process.on('uncaughtException', (err) => {
    console.error('uncaughtException — server kept alive:', err);
});
process.on('unhandledRejection', (reason) => {
    console.error('unhandledRejection — server kept alive:', reason);
});

// Configure CORS to allow credentials (cookies)
const allowedOrigins = (process.env.WHITELIST_URLS || 'http://localhost:4200')
    .split(',')
    .map(url => url.trim())
    .filter(url => url.length > 0);

const corsOptions = {
    origin: function (origin, callback) {
        // Allow requests with no origin (like mobile apps or curl requests)
        if (!origin) return callback(null, true);

        // Check if origin is in allowed list
        if (allowedOrigins.indexOf(origin) !== -1 || allowedOrigins.indexOf(origin + '/') !== -1) {
            return callback(null, true);
        }

        // Remove trailing slash and check again
        const originWithoutSlash = origin.endsWith('/') ? origin.slice(0, -1) : origin;
        if (allowedOrigins.indexOf(originWithoutSlash) !== -1) {
            return callback(null, true);
        }

        return callback(new Error('CORS policy: Origin not allowed'), false);
    },
    credentials: true, // Enable credentials (cookies, authorization headers, TLS client certificates)
    optionsSuccessStatus: 200,
    // Browsers hide all response headers from JS cross-origin except a small
    // safelist by default. File-download endpoints (e.g. MIS report generation)
    // need the client to read the real filename/record count off the response.
    exposedHeaders: ['Content-Disposition', 'X-Record-Count'],
    // Cache the CORS preflight (OPTIONS) result for 24h. Every request carries
    // custom x-encryption-* headers, which forces a preflight; without this the
    // browser re-runs the preflight round trip before every single API call.
    maxAge: 86400
};

app.use(cors(corsOptions)); // NOSONAR
const oneDay = 1000 * 60 * 60 * 24;


app.use(sessions({
    // From the environment; if unset, a random per-process secret. Nothing
    // relies on these sessions surviving a restart (auth uses JWT cookies).
    secret: process.env.SESSION_SECRET || require('crypto').randomBytes(32).toString('hex'),
    // Only store a session once something is written to it (login). With `true`,
    // every static file / bot hit created and kept an empty in-memory session.
    saveUninitialized: false,
    useNewUrlParser: true,
    cookie: {

        secure: true,           // Cookie is only sent over HTTPS

        httpOnly: true,         // Prevents JavaScript access to the cookie

        sameSite: 'Strict',     // Prevents cross-site cookie access

        path: '/',              // Restrict cookie to a specific path

        maxAge: 24 * 60 * 60 * 1000, // 1 day expiration

    },
    resave: false,

}));

// ---------------------------------------------------------------------------
// Content Security Policy (VAPT: 'CSP Misconfiguration')
//
// This one policy covers both the /api/* surface and the Angular SPA, because
// this app serves both (see express.static('dist') and the sendFile catch-all
// further down).
//
// script-src is strict: 'self' only. No 'unsafe-inline', no 'unsafe-eval', no
// 'unsafe-hashes'. Two things had to change in the frontend to make that hold,
// and BOTH must stay as they are or the app breaks at runtime:
//
//   1. src/index.html loads the theme bootstrap from /theme-init.js. It must
//      not go back to being an inline <script>.
//   2. angular.json has optimization.styles.inlineCritical = false. With it
//      enabled, the build emits
//        <link rel="stylesheet" media="print" onload="this.media='all'">
//      and that inline onload handler is the ONLY thing that applies the real
//      stylesheet. CSP blocks inline handlers, so the handler never fires and
//      the page renders with no CSS at all. This is production-only: dev builds
//      skip the optimizer, which is why it cannot be reproduced with ng serve.
//
// style-src keeps 'unsafe-inline' deliberately. Angular injects component
// styles as <style> elements at runtime, and the templates carry ~328 static
// style="..." attributes; neither can be covered by a nonce. CSS cannot
// execute script in modern browsers, so this does not reintroduce the XSS path
// the ticket is about.
//
// Set CSP_REPORT_ONLY=true to deploy this in report-only mode first: violations
// are logged to the browser console without blocking, so a new environment can
// be validated before enforcing.
// ---------------------------------------------------------------------------
const cspReportOnly = String(process.env.CSP_REPORT_ONLY).toLowerCase() === 'true';

app.use(
    helmet.contentSecurityPolicy({
        reportOnly: cspReportOnly,
        directives: {
            "default-src": ["'self'"],
            // All app JS is emitted as external, SRI-hashed bundles.
            "script-src": ["'self'"],
            // Inline event handlers (onclick=, onload=, ...) are never used.
            "script-src-attr": ["'none'"],
            // See note above on why 'unsafe-inline' stays here.
            "style-src": [
                "'self'",
                "'unsafe-inline'",
                "https://cdnjs.cloudflare.com",
                "https://fonts.googleapis.com",
            ],
            // blob: -> logo/favicon previews; the two hosts serve country flags.
            "img-src": [
                "'self'",
                "data:",
                "blob:",
                "https://flagcdn.com",
                "https://vsccpanelapi.clubclass.io",
            ],
            "font-src": [
                "'self'",
                "data:",
                "https://cdnjs.cloudflare.com",
                "https://fonts.gstatic.com",
            ],
            // environment.apiUrl is '/api' - same origin, no external calls.
            "connect-src": ["'self'"],
            // Email-template preview uses a sandboxed srcdoc iframe.
            "frame-src": ["'self'"],
            "frame-ancestors": ["'self'"],
            "form-action": ["'self'"],
            "object-src": ["'none'"],
            // Blocks <base> injection, which can redirect relative script URLs.
            "base-uri": ["'self'"],
        },
    })
);


app.use((req, res, next) => {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    next();
});


app.use(permissionsPolicy({
    features: {
        fullscreen: ['self'],
        vibrate: ['none'],
        payment: ['self'],
        syncXhr: ['none']
    }
}))
app.set("views", path.join(process.env.DIRPATH, "views"));
app.set("view engine", "ejs");
app.set('trust proxy', 1);

app.engine("ejs", ejs.renderFile);
app.use(express.static(path.join(process.env.DIRPATH, "public")));
app.use(expressdata.json({
    limit: '50mb'
}));
app.use(expressdata.urlencoded({
    limit: '50mb',
    extended: false
}));
app.use(fileUpload({
    useTempFiles: true,
    tempFileDir: '/tmp/' // NOSONAR
}));
let busboy = require('connect-busboy');
app.use(busboy());

app.use(bodyParser.json({
    limit: '50mb'
}));
app.use(bodyParser.urlencoded({
    limit: '50mb',
    extended: false,
    parameterLimit: 50000
}));
app.use(express.json({
    limit: 50000000
}));
app.use(cookieParser());

// Add global response handler middleware
app.use(responseMiddleware);


// Session validation for /api/auth too: verifyToken alone only checks the JWT
// signature/expiry, so without this a session that was revoked or idle past
// the 15-minute limit could still change the password or manage sessions.
// Public auth paths (login, refresh, logout, reset links) are in the
// validator's exception list.
app.use('/api/auth', validateSession);

// Auth routes with their own rate limiters (must be before apiRateLimiter)
app.use('/api/auth', authRouter);

// Apply general rate limiter to all other API routes (after auth routes)
app.use('/api/', apiRateLimiter);

// Session validation middleware (after rate limiter)
app.use('/api/', validateSession);

// Central admin activity capture (mutations + exports across all admin pages).
// Registers a res:finish hook only; per-route verifyToken has populated req.user
// by the time it fires. Fire-and-forget — never blocks or fails the request.
app.use('/api/', activityAudit);

app.use('/api/base', baseRouter);
app.use('/api/acquirer', acquirerRouter);
app.use('/api/merchant', merchantRouter);
app.use('/api/merchant', merchantPgpDecryptionRouter);
app.use('/api/user_management', usermanagementRouter);
app.use('/api/restrict', fraudPreventionRouter);
app.use('/api/tickets', ticketRouter);
app.use('/api/reseller', resellerRouter);
app.use('/api/coupon_mgmt', couponmgmtRouter);
app.use('/api/email-alert', emailConfigRouter);
app.use('/api/reports/templates', reportTemplateRouter); // Report Config templates (before /api/reports)
app.use('/api/reports', reportsRouter); // NEW: Reports Server routes
app.use('/api/merchant-routes', merchantRoutesRouter);
app.use('/api/merchant-roles', merchantRolesRouter);
app.use('/api/merchant-transaction-limit', require('./routes/merchant_transaction_limit'));
app.use('/api/admin-menu', adminMenuRouter);
app.use('/api/scheduler', schedulerRouter); // Scheduler routes
app.use('/api/ga4-masters', ga4MastersRouter);
app.use('/api/mis-config', misConfigRouter);
app.use('/api/bin-config', require('./routes/bin_config'));
app.use('/api/card-schema-regex', require('./routes/card_schema_regex'));
app.use('/api/txn-user-agent-logs', require('./routes/txn_user_agent_logs'));
app.use('/api/acquirer-status-responses', require('./routes/acquirer_status_responses'));
app.use('/api/merchant-card-scheme-config', require('./routes/merchant_card_scheme_config'));
// app.use('/db-migrations', dbMigrationRoute); // disabled
app.use('/db-migrations', (req, res) => res.status(404).json({ success: false, message: 'Not found' }));

// Self-scheduling cron jobs
require('./controllers/funnel_report_scheduler.controller');

// Initialize PGP Decryption Scheduler (runs every hour)
const cron = require('node-cron');
const PGPDecryptionService = require('./services/pgp-decryption.service');

// Schedule PGP Decryption to run every hour — processes ALL merchants with PGP config
cron.schedule('0 * * * *', async () => {
    
    try {
        const pgpService = new PGPDecryptionService();
        await pgpService.executeAll(); // Process ALL merchants       
    } catch (error) {
    }
}, {
    timezone: 'Asia/Kolkata'
});

// BIN Config migration (idempotent — runs once when merchantbinconfigs is empty)
const migrateBinConfig = require('./scripts/migrate-bin-config');
migrateBinConfig();

// Card Scheme seed (idempotent — runs once when cardSchemaRegex is empty)
const seedCardSchemes = require('./scripts/seed-card-schemes');
seedCardSchemes();

// MerchantBinConfig seed (idempotent — syncs merchant.monitoring.restrictbinrange → merchantBinConfig on every load)
const seedMerchantBinConfig = require('./scripts/seed-merchant-bin-config');
seedMerchantBinConfig();

// MerchantTemplate seed (idempotent — assigns templates only to MIDs that exist in DB)
const seedMerchantTemplates = require('./scripts/seed-merchant-templates');
seedMerchantTemplates();


// Apply strict rate limiting to file upload endpoint
// Login required; images only (the extension comes from a fixed map, never
// from the client's MIME type string).
const UPLOAD_IMAGE_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
app.post('/api/upload', require('./middleware/auth'), function (req, res) {
    try {
        if (!req.files || Object.keys(req.files).length === 0 || !req.files.file) {
            return res.status(400).send('No files were uploaded.');
        }
        const ext = UPLOAD_IMAGE_EXT[req.files.file.mimetype];
        if (!ext) {
            return res.status(400).send({ status: false, message: 'Only PNG, JPEG, GIF or WebP images are allowed.' });
        }
        let filename = uuid.v1() + "." + ext;
        const filePath = path.join(process.env.DIRPATH, '/uploads/');
        fs.access(filePath, function (error) {
            if (error) {
                fs.mkdirSync(filePath);
            }
        })
        req.files.file.mv(filePath + filename, function (err) {
            if (err)
                return res.status(500).send(err);
            res.send({
                status: true,
                filename: filename
            });
        });
    } catch (Err) {
        res.send({
            status: false
        });
    }
});
app.get('/api/assets/image/:name', function (req, res) {
    try {
        // Only a bare file name inside uploads/ (this route used to read any
        // file on the server, e.g. ..%2F..%2Fserver%2F.env).
        const imgPath = require('./utils/safePath').resolveInside(path.join(process.env.DIRPATH, '/uploads/'), req.params.name);
        if (!imgPath) {
            return res.status(400).send({ status: false });
        }
        let img = fs.readFileSync(imgPath);

        res.writeHead(200, {
            'Content-Type': minetype(req.params.name)
        });
        res.end(img, 'binary');
    } catch (Err) {
        res.send({
            status: false
        });
    }
});

app.get('/demo', async function (req, res, next) {
    res.render('index');
});



function minetype(name) { // NOSONAR
    name = name.substring(name.length - 3, name.length).toLowerCase();
    if (name == "gif") {
        return 'image/gif';
    } else if (name == "peg") {
        return 'image/jpeg';
    } else if (name == "png") {
        return 'image/png';
    } else if (name == "jpg") {
        return 'image/jpg';
    } else if (name == "mov") {
        return 'video/quicktime ';
    } else if (name == "mp4") {
        return 'video/mp4';
    } else if (name == "flv") {
        return 'video/x-flv';
    } else if (name == "pdf") {
        return 'application/pdf';
    } else if (name == "doc") {
        return 'application/vnd.ms-xpsdocument';
    } else if (name == "docx") {
        return 'application/vnd.ms-xpsdocument';
    } else if (name == "xls") {
        return 'application/vnd.ms-excel';
    } else if (name == "csv") {
        return 'text/csv';
    } else if (name == "css") {
        return 'text/css';
    } else if (name == "svg") {
        return 'image/svg+xml';
    } else if (name == "map") {
        return 'text/map';
    } else if (name == ".js") {
        return 'application/javascript';
    } else if (name == "js") {
        return 'application/javascript';
    }
}

// Use process.env.DIRPATH for static and dist paths to avoid undefined errors
// Angular build output: files with a content hash in the name (main-TSZH6X6A.js,
// chunk-*.js, styles-*.css) never change, so the browser may keep them for a year.
// index.html (and anything unhashed) must be revalidated so a deploy shows up at once.
const HASHED_ASSET = /-[A-Z0-9]{8}\.(js|css)$/;
app.use(express.static(path.join(process.env.DIRPATH, 'dist'), {
    setHeaders: (res, filePath) => {
        if (HASHED_ASSET.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
            res.setHeader('Cache-Control', 'no-cache');
        }
    }
}));

// Add 404 handler for undefined API routes (must be before catch-all route)
app.use((req, res, next) => {
    // Check if the request is for an API endpoint that doesn't exist
    if (req.path.startsWith('/api/')) {
        return notFoundHandler(req, res, next);
    }
    next();
});

// Place this AFTER all your API/static routes
app.get(/^\/(?!api|public|uploads|assets).*/, function (req, res) {
    const distIndex = path.resolve(process.env.DIRPATH, 'dist/index.html');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(distIndex);
});

// Add global error handler (should be last)
app.use(globalErrorHandler);

app.use((err, req, res, next) => {
    if (err instanceof URIError) {
        console.error('Failed to decode param:', err);
        res.sendStatus(400)
    } else {
        next(err);
    }
});


const port = config.port;
let server; // captured so shutdown signals can close it and free the port
db.once('open', async function () {
    // Auto-seed permission_master on startup (idempotent — safe to run every time).
    // This ensures UAT/PROD always have the latest pages without manual steps.
    try {
        const PermissionMaster = require('./models/permission_master');
        const accessMiddleware = require('./middleware/acccess');
        const merchantAccessMiddleware = require('./middleware/merchantAccess');

        const slug = (s) =>
            String(s || '').trim().toLowerCase()
                .replace(/^\/+/, '')
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '');

        const rows = [];

        // Admin rows from acccess.js
        let order = 0;
        const groups = accessMiddleware.side() || [];
        groups.forEach((group) => {
            const groupId = 'grp-' + slug(group.label);
            rows.push({ panel: 'admin', pageId: groupId, parentId: null, label: group.label, route: '', icon: group.icon || '', svg: '', access: [], order: order++, status: true });
            (group.children || []).forEach((child) => {
                rows.push({ panel: 'admin', pageId: slug(child.route) || slug(group.label + '-' + child.label), parentId: groupId, label: child.label, route: child.route || '', icon: '', svg: child.svg || '', access: Array.isArray(child.access) ? child.access : [], order: order++, status: true });
            });
        });

        // Merchant rows from merchantAccess.js
        const menus = merchantAccessMiddleware.menus() || [];
        menus.forEach((item, mi) => {
            if (!item.id) return;
            rows.push({ panel: 'merchant', pageId: item.id, parentId: null, label: item.title, route: item.page || '', icon: item.icon || '', svg: '', access: [], order: mi, status: true });
            (item.submenu || []).forEach((sub, si) => {
                rows.push({ panel: 'merchant', pageId: sub.id, parentId: item.id, label: sub.title, route: sub.page || '', icon: sub.icon || '', svg: '', access: [], order: si, status: true });
            });
        });

        // Upsert — only inserts missing rows, never overwrites manual edits
        for (const row of rows) {
            await PermissionMaster.updateOne(
                { panel: row.panel, pageId: row.pageId },
                { $setOnInsert: row },   // $setOnInsert → only writes if the doc doesn't exist
                { upsert: true }
            );
        }
    } catch (seedErr) {
        // Non-fatal — log and continue so the server still starts
        console.error('permission_master seed error:', seedErr.message);
    }

    // One-time data migrations (each runs once per database; see
    // services/startupMigrations.js). After the seed, so pages exist.
    try {
        await require('./services/startupMigrations').runStartupMigrations();
    } catch (migrationErr) {
        // Non-fatal — log and continue so the server still starts
        console.error('startup migrations error:', migrationErr.message);
    }

    // Initialize the scheduler module
    try {
        await initScheduler(app);
    } catch (schedulerErr) {
        console.error('Scheduler initialization error:', schedulerErr.message);
        // Non-fatal — continue even if scheduler fails to init
    }

    // Recover report-generation records orphaned by a crash/restart while they
    // were being generated. These stay stuck in 'INITIATED' ("Processing")
    // forever because the only place that flips them to FAILED is a catch
    // block inside the same process that just died. Mark any INITIATED report
    // older than 30 minutes as FAILED on boot so the UI reflects reality and
    // the user can re-generate instead of watching a dead job.
    try {
        const orderTransactionReports = require('./models/order_transaction_reports');
        const staleCutoff = new Date(Date.now() - 30 * 60 * 1000);
        const recovered = await orderTransactionReports.updateMany(
            { status: 'INITIATED', createdAt: { $lt: staleCutoff } },
            { $set: { status: 'FAILED' } }
        );
        if (recovered.modifiedCount > 0) {
        }
    } catch (recoveryErr) {
        console.error('Stale report recovery error:', recoveryErr.message);
        // Non-fatal — continue even if recovery fails
    }

    //cronJobs()
    server = app.listen(port, () => {
        // Node's default keep-alive timeout is 5s, shorter than the ELB idle
        // timeout (60s). The ELB then reuses a connection Node has just closed
        // and answers 502. Keep Node's timeouts above the ELB's; headersTimeout
        // must stay greater than keepAliveTimeout.
        server.keepAliveTimeout = 65 * 1000;
        server.headersTimeout = 66 * 1000;

        // Starter Report Config templates (create-only, never overwrites admin edits)
        seedReportTemplates().catch(err => console.error('Failed to seed report templates:', err));

        // Auto-seed report configs (creates/updates configs from code definition)
        seedReportConfigs().then(() => {
            // Initialize Report Scheduler
            reportScheduler.initialize().catch(err => {
                console.error('Failed to initialize report scheduler:', err);
            });
        }).catch(err => {
            console.error('Failed to seed report configs:', err);
            // Still try to initialize scheduler even if seeding fails
            reportScheduler.initialize().catch(err => {
                console.error('Failed to initialize report scheduler:', err);
            });
        });
    });
});

// Graceful shutdown: close the HTTP server (releasing the port) and the DB
// connection before exiting. Without this, restart signals were ignored and
// the old process kept holding the port, so nodemon's restarts silently failed.
// SIGUSR2 is what nodemon sends on restart; SIGTERM/SIGINT cover manual kills.
const shutdown = (signal) => {
    const done = () => {
        mongoose.connection.close(false).finally(() => process.exit(0));
    };
    if (server) {
        server.close(done);
        // Force-exit if connections don't drain in time.
        setTimeout(() => process.exit(0), 5000).unref();
    } else {
        done();
    }
};

['SIGINT', 'SIGTERM'].forEach((sig) => process.on(sig, () => shutdown(sig)));
// nodemon restarts by sending SIGUSR2; close cleanly then re-raise so nodemon
// can spawn the new process (listen once to avoid trapping our own re-raise).
process.once('SIGUSR2', () => {
    const relaunch = () => process.kill(process.pid, 'SIGUSR2');
    if (server) {
        server.close(() => mongoose.connection.close(false).finally(relaunch));
        setTimeout(relaunch, 5000).unref();
    } else {
        relaunch();
    }
});