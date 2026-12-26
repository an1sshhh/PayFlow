const { assertResetAllowed } = require('../scripts/lib/resetGuard.js');

describe('seed --reset guard', () => {
	const LOCAL = 'mongodb://127.0.0.1:27017/payflow?replicaSet=rs0';

	it('drops only the local "payflow" database without a confirmation', () => {
		expect(() => assertResetAllowed(LOCAL, null)).not.toThrow();
		expect(() => assertResetAllowed('mongodb://localhost,[::1]:27018/payflow', null)).not.toThrow();
		for (const uri of [
			'mongodb://127.0.0.1:27017/other',
			'mongodb://db.example.com:27017/payflow',
			'mongodb://127.0.0.1:27017,db.example.com:27017/payflow',
			'mongodb://localhost:pw@db.example.com/payflow',
			'mongodb+srv://user:pw@cluster.example.com/payflow',
		]) {
			expect(() => assertResetAllowed(uri, null)).toThrow('--confirm-reset');
		}
	});

	it('accepts a confirmation only when it names the database', () => {
		const remote = 'mongodb+srv://user:hunter2@cluster.example.com/staging';
		expect(() => assertResetAllowed(remote, 'staging')).not.toThrow();
		expect(() => assertResetAllowed(remote, 'payflow')).toThrow('REMOTE');
		expect(() => assertResetAllowed(LOCAL, 'staging')).toThrow();
		expect(() => assertResetAllowed(remote, null)).not.toThrow('hunter2');
	});

	it('refuses a URI without a database name, whatever was confirmed', () => {
		const uri = 'mongodb+srv://user:pw@cluster.example.com/';
		expect(() => assertResetAllowed(uri, null)).toThrow('names no database');
		expect(() => assertResetAllowed(uri, 'test')).toThrow('names no database');
	});
});
