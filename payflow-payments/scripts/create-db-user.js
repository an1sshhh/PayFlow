/**
 * Creates the database user named in .env, inside the payments database (the connection string
 * authenticates against that database, not "admin"). For a local MongoDB that runs without --auth.
 *
 *   node scripts/create-db-user.js
 */
const mongoose = require('mongoose');

const { db } = require('../src/config.js');

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '::1'];

const createUser = async () => {
	if (!LOCAL_HOSTS.includes(db.host)) {
		throw new Error(`Refusing to create a user on ${db.host}: local databases only`);
	}
	await mongoose.connect(`mongodb://${db.host}:${db.port}/${db.name}`, { serverSelectionTimeoutMS: 5000 });
	await mongoose.connection.db.command({
		createUser: db.user,
		pwd: db.password,
		roles: [{ role: 'readWrite', db: db.name }],
	});
	process.stdout.write(`Created user ${db.user} in ${db.name}\n`);
};

createUser()
	.catch((error) => {
		process.stderr.write(`${error.message}\n`);
		process.exitCode = 1;
	})
	.finally(() => mongoose.disconnect());
