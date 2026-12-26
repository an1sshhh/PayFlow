/**
 * Adds what the panel needs and does not create itself: the first administrator, the site and mail settings,
 * email templates, the merchant approval steps and Razorpay's extra status codes.
 * Local MongoDB or payflow-server's cluster only. Existing records are left as they are, so it is safe to run again.
 *
 *   ADMIN_EMAIL=you@vernost.com node local/seed.js
 *
 * Optional: ADMIN_NAME, ADMIN_PASSWORD (12 to 50 characters; generated and printed when left out).
 */
const crypto = require('node:crypto');
const path = require('node:path');

const bcrypt = require('../server/node_modules/bcryptjs');
const dotenv = require('../server/node_modules/dotenv');
const mongoose = require('../server/node_modules/mongoose');

const { assertAllowedDb } = require('../../payflow-payments/local/allowed-db.js');

dotenv.config({ path: path.join(__dirname, '..', 'server', '.env'), quiet: true });

const { MONGODB_URI, ENV, ADMIN_NAME = 'PayFlow Admin' } = process.env;
const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(15).toString('base64url');

const page = (heading, body) =>
	`<div style="font-family:Arial,sans-serif;background:#FFFFFF;color:#0D1B2A;font-size:14px;line-height:1.5;padding:24px;">
<h2 style="color:#1A5FBE;font-size:20px;">${heading}</h2>${body}<p>{{APPLICATION_NAME}}</p></div>`;
const signIn =
	'<p>Hi {{firstName}},</p><p>Account: {{email}}<br>Time: {{loginTime}}<br>Device: {{device}}<br>Browser: {{browser}}<br>Operating system: {{os}}<br>IP address: {{ipAddress}}</p>';

// The placeholders are the ones the calling code fills in. MERCHNAT_VERIFICATION is spelled that way in the code.
const TEMPLATES = [
	['EMAIL_OTP', 'Your sign-in code', page('Your sign-in code', '<p>Your one-time code is <b>{{otp}}</b>. Do not share it.</p>')],
	['LOGIN_INITIATED', 'Sign-in started on your account', page('Sign-in started', signIn)],
	['NEW_DEVICE_LOGIN', 'New device trying to sign in', page('New device trying to sign in', signIn)],
	['SINGLE-ACTIVE-SESSION', 'New sign-in ended your other session', page('Your other session was signed out', signIn)],
	[
		'RESETLINK_EMAIL',
		'Reset your password',
		page('Reset your password', '<p>Hi {{username}},</p><p><a href="{{configlocation}}">Choose a new password</a></p>'),
	],
	[
		'ADMIN_PASSWORD_CHANGED',
		'Your password was changed',
		page(
			'Your password was changed',
			'<p>Hi {{firstName}},</p><p>Time: {{changedAt}}<br>Method: {{method}}<br>IP address: {{ipAddress}}</p><p>If this was not you, <a href="{{resetLink}}">reset your password</a>.</p>'
		),
	],
	[
		'MERCHANT_REGISTRATION',
		'We received your registration',
		page('Registration received', '<p>Hi {{name}},</p><p><a href="{{url}}">View your registration</a></p>'),
	],
	[
		'MERCHNAT_VERIFICATION',
		'Verify your registration',
		page('Verify your registration', '<p>Hi {{name}},</p><p><a href="{{url}}">Verify</a></p>'),
	],
	[
		'KEY_PASS_SHARE',
		'Your merchant credentials',
		page(
			'Your merchant credentials',
			'<p>Hi {{name}},</p><p>MID: {{mid}}<br>Password: {{password}}<br>Terminal: {{terminal_name}}<br>API key: {{terminal_apikey}}</p><p><a href="{{configlocation}}">Set your password</a></p>'
		),
	],
];

// Returned by the payment server's Razorpay client but missing from the panel's built-in list
// (server/controllers/integrationconfig.js). The panel adds codes stored in this collection.
const RAZORPAY_CODES = ['authorized', 'REFUNDED', 'PARTIAL_REFUNDED', 'REFUND_PENDING', 'REFUND_FAILED'];

const seed = async () => {
	if (!MONGODB_URI) throw new Error('Run "node local/setup-env.js" first.');
	if (String(ENV).toUpperCase() === 'PROD') throw new Error('Refusing to seed PROD');
	assertAllowedDb(MONGODB_URI);
	if (!/^[^@\s]+@(vernost\.com|vernost\.in)$/.test(email)) {
		throw new Error('Set ADMIN_EMAIL to a vernost.com or vernost.in address: the panel accepts no other domain.');
	}
	if (password.length < 12 || password.length > 50) throw new Error('ADMIN_PASSWORD must be 12 to 50 characters');

	await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
	const now = new Date();
	const insertMissing = (name, filter, values) =>
		mongoose.connection
			.collection(name)
			.updateOne(filter, { $setOnInsert: { ...values, createdAt: now, updatedAt: now } }, { upsert: true });

	const admin = await insertMissing(
		'mst_users',
		{ email },
		{
			name: ADMIN_NAME,
			password: bcrypt.hashSync(password, 12),
			// The literal "admin" is the superuser. Every other user stores the id of a role.
			role: 'admin',
			rid: crypto.randomUUID(),
			status: true,
			locked: false,
			is_deleted: false,
		}
	);
	await insertMissing('sites_configs', {}, { name: 'PayFlow' });
	// Port 1025 is local/mail-catcher.js. Replace it in the panel (SMTP settings) to send real email.
	await insertMissing('smtp_configs', {}, {
		Server: '127.0.0.1',
		PORT: '1025',
		User: '',
		Password: '',
		from_email: 'no-reply@payflow.local',
		Bcc: '',
	});
	for (const [code, subject, html] of TEMPLATES) {
		await insertMissing('email_templates', { tmp_code: code }, { subject, tmp_template: html });
	}
	// Approving a merchant registration reads the first workflow. The panel has no working editor for it.
	await insertMissing('workflows', {}, {
		type: 'workflow_override',
		nodes: [],
		connections: [
			{ from: { title: 'Start' }, to: { title: 'admin' } },
			{ from: { title: 'admin' }, to: { title: 'Finish' } },
		],
	});
	await insertMissing('businesses', { code: 'GENERAL' }, { name: 'General', status: true });
	await insertMissing(
		'integrationconfigs',
		{ key: 'razorpay.nonseamless' },
		{ title: 'Razorpay', statusCodes: RAZORPAY_CODES.map((code) => ({ code, desc: code })) }
	);

	process.stdout.write(
		admin.upsertedCount
			? `Administrator created:\n  email: ${email}\n  password: ${password}\n`
			: `${email} already exists; its password was not changed.\n`
	);
};

seed()
	.catch((error) => {
		process.stderr.write(`${error.message}\n`);
		process.exitCode = 1;
	})
	.finally(() => mongoose.disconnect());
