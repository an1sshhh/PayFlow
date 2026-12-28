process.env.NODE_ENV = 'SIT';
process.env.LOG_DIR = '/tmp/payflow-logs';
process.env.APP_PATH = process.cwd();
process.env.APP_URL = 'https://' + process.env.VERCEL_URL;

const app = require('../src/app');
const { preloadCache } = require('../src/cache/preloadCache');
const database = require('../src/database');
const { initCheckoutKeys } = require('../src/shared/utils/checkoutCrypto');

initCheckoutKeys();
let ready;

module.exports = async (req, res) => {
    ready ??= database.connect().then(async () => {
        if (await database.healthCheck()) await preloadCache();
    });
    await ready;
    if (!(await database.healthCheck())) {
        ready = undefined;
        res.statusCode = 503;
        return res.end('Database unavailable');
    }
    return app(req, res);
};
