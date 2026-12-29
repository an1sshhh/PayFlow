const crypto = require('crypto');

const DocsLoginCode = require('../../database/models/docsLoginCode.js');
const emailService = require('../../shared/EmailService.js');
const AppLogger = require('../../shared/loggers/AppLogger.js');

// Email one-time-code sign-in for the developer docs (/docs).
//
// Only addresses on ALLOWED_DOMAINS may sign in. A 6-digit code is emailed,
// valid for 10 minutes, single-use, 5 guesses max. Key material is derived from
// the app's existing at-rest key, ENCRYPT_PASSWORD; without it docs stay closed.

const ALLOWED_DOMAINS = ['payflow.local'];
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_ATTEMPTS = 5;

const isConfigured = () => Boolean(process.env.ENCRYPT_PASSWORD);

const deriveKey = (purpose) =>
	crypto.createHash('sha256').update(`payflow-docs-${purpose}:${process.env.ENCRYPT_PASSWORD}`).digest();

const sessionKey = () => deriveKey('session');

const normaliseEmail = (email) =>
	String(email ?? '')
		.trim()
		.toLowerCase()
		.slice(0, 254);

const isAllowedEmail = (email) => {
	const match = /^[^\s@]+@([^\s@]+)$/.exec(normaliseEmail(email));
	return Boolean(match) && ALLOWED_DOMAINS.includes(match[1]);
};

const maskEmail = (email) => email.replace(/^(.)[^@]*/, '$1***');

const hashCode = (email, code) =>
	crypto.createHmac('sha256', deriveKey('login-code')).update(`${email}:${code}`).digest('hex');

const escapeHtml = (value) =>
	String(value).replace(
		/[&<>"']/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
	);

const buildEmail = (code, siteName) => {
	const name = escapeHtml(siteName);
	return {
		// The code is deliberately NOT in the subject: subjects show on lock screens
		// and in notification previews, and are kept in mail-provider logs.
		subject: `Your ${siteName} Docs sign-in code`,
		text: `Your ${siteName} Docs sign-in code is ${code}. It expires in 10 minutes and can be used once. If you did not request it, ignore this email.`,
		html: `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"></head><body bgcolor="#FFFFFF" style="margin:0;padding:0;background:#FFFFFF">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#FFFFFF" style="background:#FFFFFF"><tr><td align="center" style="padding:24px 16px">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" bgcolor="#FFFFFF" style="max-width:480px;width:100%;background:#FFFFFF;border:1px solid #EDE6EF;border-radius:12px"><tr><td style="padding:24px;font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#25122C">
	<p style="margin:0 0 16px;font-size:18px;font-weight:bold;color:#59176B">${name} Docs</p>
	<p style="margin:0 0 12px">Use this code to sign in to the developer documentation:</p>
	<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" bgcolor="#F3E8F6" style="padding:14px;background:#F3E8F6;border-radius:9px;font-family:Arial,Helvetica,sans-serif;font-size:32px;font-weight:bold;letter-spacing:6px;color:#59176B">${code}</td></tr></table>
	<p style="margin:16px 0 12px">It expires in 10 minutes and can be used once. If you did not request it, you can ignore this email.</p>
	<p style="margin:24px 0 0;font-size:12px;color:#6B5A72">Strictly Confidential — PayFlow</p>
</td></tr></table>
</td></tr></table>
</body></html>`,
	};
};

/**
 * Emails a fresh code to an allowed address. Returns
 *   { success: true } | { success: false, reason: 'not_allowed' | 'cooldown' | 'send_failed' }
 */
const requestCode = async (rawEmail, siteName = 'PayFlow') => {
	const email = normaliseEmail(rawEmail);
	if (!isAllowedEmail(email)) {
		return { success: false, reason: 'not_allowed' };
	}
	const existing = await DocsLoginCode.findOne({ email }, { sent_at: 1 });
	if (existing && existing.sent_at.getTime() > Date.now() - RESEND_COOLDOWN_MS) {
		return { success: false, reason: 'cooldown' };
	}
	const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
	const now = Date.now();
	await DocsLoginCode.findOneAndUpdate(
		{ email },
		{
			$set: {
				code_hash: hashCode(email, code),
				attempts: 0,
				sent_at: new Date(now),
				expires_at: new Date(now + CODE_TTL_MS),
			},
		},
		{ upsert: true }
	);
	const sent = await emailService.sendPrivateEmail({ to: email, ...buildEmail(code, siteName) });
	if (!sent.status) {
		await DocsLoginCode.deleteOne({ email });
		// Never log the code, the full address or SMTP details — only enough to
		// tell ops that mail delivery is failing.
		AppLogger.error(
			{ step: 'DOCS_LOGIN_EMAIL_FAILED', status: 'FAILED', extraData: { to: maskEmail(email), code: sent.errorCode } },
			{ message: 'Docs sign-in email could not be sent' }
		);
		return { success: false, reason: 'send_failed' };
	}
	return { success: true };
};

/**
 * Checks a code. Correct => the row is deleted (single use) and the normalised
 * email is returned. Wrong => attempts++, and the code is discarded after 5.
 */
const verifyCode = async (rawEmail, rawCode) => {
	const email = normaliseEmail(rawEmail);
	const code = String(rawCode ?? '').replace(/\s/g, '');
	if (!isAllowedEmail(email) || !/^\d{6}$/.test(code)) {
		return null;
	}
	const row = await DocsLoginCode.findOne({ email });
	if (!row || row.expires_at.getTime() < Date.now() || row.attempts >= MAX_ATTEMPTS) {
		return null;
	}
	const ok = crypto.timingSafeEqual(Buffer.from(hashCode(email, code)), Buffer.from(row.code_hash));
	if (!ok) {
		const updated = await DocsLoginCode.findOneAndUpdate({ _id: row._id }, { $inc: { attempts: 1 } }, { new: true });
		if (updated && updated.attempts >= MAX_ATTEMPTS) {
			await DocsLoginCode.deleteOne({ _id: row._id });
		}
		return null;
	}
	// Delete-then-check makes the code single-use even under concurrent submits.
	const { deletedCount } = await DocsLoginCode.deleteOne({ _id: row._id, code_hash: row.code_hash });
	return deletedCount === 1 ? email : null;
};

module.exports = {
	ALLOWED_DOMAINS,
	isAllowedEmail,
	isConfigured,
	requestCode,
	sessionKey,
	verifyCode,
};
