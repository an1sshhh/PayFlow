const { dbNameFromUri } = require('../../src/database/index.js');

const DEV_DATABASE = 'payflow';
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** @returns {boolean} true when every host of a mongodb:// URI is this machine */
function isLocalUri(uri) {
	const authority = /^mongodb:\/\/([^/?]+)/.exec(uri)?.[1];
	if (!authority) return false; // mongodb+srv:// always names a remote cluster
	const hosts = authority.slice(authority.lastIndexOf('@') + 1).split(',');
	return hosts.every((host) => LOCAL_HOSTS.includes(host.replace(/:\d+$/, '').toLowerCase()));
}

/**
 * `seed --reset` drops the database of MONGODB_URI. Only "payflow" on this machine is dropped
 * without a question; any other one must be named with `--confirm-reset <database>`.
 * @param {string} uri
 * @param {string|null} confirmed value of --confirm-reset
 * @throws {Error} when the reset is not allowed (never prints the URI: it may hold a password)
 */
function assertResetAllowed(uri, confirmed) {
	const dbName = dbNameFromUri(uri);
	if (dbName === '') throw new Error('--reset refused: MONGODB_URI names no database');
	if (confirmed === dbName) return;
	if (confirmed === null && dbName === DEV_DATABASE && isLocalUri(uri)) return;
	throw new Error(
		`--reset would drop the database "${dbName}" ${isLocalUri(uri) ? 'on this machine' : 'on a REMOTE server'}. ` +
			`To do that, run: npm run seed -- --reset --confirm-reset ${dbName}`
	);
}

module.exports = { assertResetAllowed };
