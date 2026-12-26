/**
 * Seeds the local development database (MONGODB_URI, normally "payflow") with everything the
 * admin panel needs to show a working platform. Idempotent: running it again only adds what is
 * missing; the payment history is generated once (when the demo merchant has no payments yet).
 *
 *   npm run seed                         # identities, configuration and 14 days of history
 *   npm run seed -- --reset              # first DROPS the database named in MONGODB_URI
 *                                        # (refused unless it is "payflow" on this machine)
 *   npm run seed -- --reset --confirm-reset <database>   # drops another or a remote database: name it
 *   npm run seed -- --payments 500       # size of the history (default 320, plus an outage burst)
 *   npm run seed -- --no-history         # identities and configuration only
 *
 * With --reset, or when the history still has to be generated, stop the API server first: the seed
 * then serves the dev webhook sink on the API port itself, and a running server's job worker would
 * interfere with the history it writes (the seed refuses to start while the port is taken).
 *
 * What it creates (development credentials - the seed refuses to run with NODE_ENV=production):
 *
 *   Platform admin   admin@payflow.local / Admin@12345
 *   Demo merchant    mer_demo000000000000000001  "Demo Store" (demo-store)
 *     owner          owner@demo.payflow.local     / Demo@12345
 *     developer      developer@demo.payflow.local / Demo@12345
 *     analyst        analyst@demo.payflow.local   / Demo@12345
 *   API key          pf_sk_DemoKeyPayFlowLocalDevelopment0000000001  (printed when it is created;
 *                    a fixed value so scripts/simulateTraffic.js and curl examples work everywhere)
 *
 *   + the Razorpay gateway row, three routing rules, two webhook endpoints (dev sink), and a
 *     payment history created through the real services and the REAL Razorpay client, whose HTTP
 *     layer is swapped for the in-memory Razorpay mock of the test suite (no network, no keys):
 *     hosted-checkout completions, declines, cancellations, Razorpay webhooks, a Razorpay outage,
 *     captures, refunds, ledger postings, gateway metrics, webhook deliveries with retries, daily
 *     settlements.
 *     Every Razorpay-side record is marked as demo data (receipts demo_..., notes.demo = 'true',
 *     gateway_transactions.demo = true) so nobody mistakes it for a real Razorpay payment.
 */

// Seed-specific defaults, set before src/config.js is loaded (dotenv never overrides them):
// no background worker, and only warnings in the log files.
process.env.JOBS_ENABLED = 'false';
process.env.LOG_CONSOLE = process.env.LOG_CONSOLE ?? 'false';
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'warn';

const { runSeed } = require('./lib/seedRunner.js');

runSeed(process.argv.slice(2)).then(
	() => process.exit(0),
	(error) => {
		console.error(`Seed failed: ${error?.stack || error}`);
		process.exit(1);
	}
);
