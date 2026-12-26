/**
 * Which databases the local scripts may write to: a MongoDB on this machine, or the cluster in payflow-server/.env.
 * payflow-payments and payflow-admin-panel own that database now. Do not run payflow-server on it: its `merchants`,
 * `refunds` and `status_codes` have different shapes.
 */
const fs = require('node:fs');
const path = require('node:path');

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

const parse = (uri) => {
	const url = new URL(uri);
	return { host: url.hostname, name: url.pathname.slice(1) };
};

const payflowServerUri = () => {
	const file = path.join(__dirname, '..', '..', 'payflow-server', '.env');
	if (!fs.existsSync(file)) return undefined;
	return /^MONGODB_URI=["']?([^"'\r\n]+)/m.exec(fs.readFileSync(file, 'utf8'))?.[1].trim();
};

const assertAllowedDb = (uri) => {
	const target = parse(uri);
	const own = payflowServerUri() && parse(payflowServerUri());
	if (!LOCAL_HOSTS.includes(target.host) && target.host !== own?.host) {
		throw new Error(`Refusing to use ${target.host}: only a local MongoDB or the cluster in payflow-server/.env`);
	}
	if (!target.name) throw new Error('The database address must include a database name');
};

module.exports = { assertAllowedDb, payflowServerUri };
