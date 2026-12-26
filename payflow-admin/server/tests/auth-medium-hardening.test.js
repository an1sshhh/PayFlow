/**
 * Medium-severity auth hardening
 *
 * 1. OTPs are stored as a keyed hash; checkOtp verifies hashed and legacy records.
 * 2. Server-side OTP send limit (resend_count per resend_time_limit_minutes),
 *    counting every send; checkResendCount agrees with it.
 * 3. Unknown email on sendOTPVerify answers exactly like a wrong password.
 * 4. Refresh tokens rotate; the old token works briefly (concurrent tabs) and
 *    reuse after that revokes the session; the refresh body carries no token.
 * 5. bcrypt cost comes from config (default 12); JWTs are verified as HS256 only.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

vi.mock('../models/merchant_bin_config', () => {
  function MockMerchantBinConfig() {}
  MockMerchantBinConfig.syncIndexes = vi.fn().mockResolvedValue({});
  return MockMerchantBinConfig;
});
vi.mock('../controllers/funnel_report_scheduler.controller', () => ({
  refreshFunnelSchedules: vi.fn().mockResolvedValue({}),
}));
vi.mock('../services/payout_reports', () => ({
  generateOrderReports: vi.fn().mockResolvedValue(null),
}));

let base;
let users;
let config;
let OtpStore;
let ResendCount;
let Users;
let UserSession;
let SessionService;
let otpHash;
let emailOtpHelper;
let cryptoService;
let jwt;
let bcrypt;
let axios;

function fakeRes() {
  const res = { statusCode: 200, body: undefined, cookies: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.cookie = (name, value) => { res.cookies[name] = value; return res; };
  res.clearCookie = () => res;
  return res;
}

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  process.env.ENCRYPT_PASSWORD = process.env.ENCRYPT_PASSWORD || 'unit-test-shared-key';
  vi.resetModules();
  globalThis.generateOrderReports = () => {};
  config = require('../config');
  OtpStore = require('../models/otp_store');
  ResendCount = require('../models/resendCount');
  Users = require('../models/user_management');
  UserSession = require('../models/user_session');
  SessionService = require('../services/sessionService');
  otpHash = require('../services/otpHash');
  emailOtpHelper = require('../../email_service/utils/otpHelper');
  cryptoService = require('../services/crypto');
  jwt = require('jsonwebtoken');
  bcrypt = require('bcryptjs');
  axios = require('axios');
  base = require('../controllers/base.controller');
  users = require('../controllers/users');
});

afterEach(() => vi.restoreAllMocks());

const EMAIL = 'admin@payflow.local';

describe('OTP hashing', () => {
  it('server and email service compute the same hash', () => {
    expect(otpHash.hashOTP(EMAIL, '123456')).toBe(emailOtpHelper.hashOTP(EMAIL, '123456'));
    expect(otpHash.hashOTP(' Admin@payflow.local ', '123456')).toBe(otpHash.hashOTP(EMAIL, '123456'));
    expect(otpHash.hashOTP(EMAIL, '123456')).not.toBe(otpHash.hashOTP(EMAIL, '123457'));
    expect(otpHash.hashOTP(EMAIL, '123456')).not.toContain('123456');
  });

  const record = (extra) => ({ email: EMAIL, expiresAt: new Date(), ...extra });

  const check = async (stored, otp, otpAgeMs = 1000) => {
    // checkOtp reads via aggregate so the OTP age comes from the DB clock.
    vi.spyOn(OtpStore, 'aggregate').mockResolvedValue(stored ? [{ ...stored, otpAgeMs }] : []);
    // 1st call reserves an attempt, 2nd call claims the OTP.
    const claim = vi.spyOn(OtpStore, 'findOneAndUpdate').mockResolvedValue({ _id: 'x', otpFailedCount: 1 });
    vi.spyOn(OtpStore, 'updateOne').mockResolvedValue({});
    const res = fakeRes();
    await base.checkOtp({ body: { email: EMAIL, otp } }, res);
    return { body: res.body, claim };
  };

  it('verifies a hashed record and claims it by hash', async () => {
    const { body, claim } = await check(record({ otpHash: otpHash.hashOTP(EMAIL, '654321') }), '654321');
    expect(body.status).toBe(true);
    const claimCall = claim.mock.calls.find(([f]) => 'otpHash' in f);
    expect(claimCall[0].otpHash).toBe(otpHash.hashOTP(EMAIL, '654321'));
  });

  it('rejects a wrong code against a hashed record', async () => {
    const { body } = await check(record({ otpHash: otpHash.hashOTP(EMAIL, '654321') }), '111111');
    expect(body.status).toBe(false);
  });

  it('still verifies a legacy plain record (rolling deploy)', async () => {
    const { body } = await check(record({ otp: '222222' }), '222222');
    expect(body.status).toBe(true);
  });

  it('accepts the legacy plain code when the hash was made with another key, and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { body } = await check(record({ otpHash: 'f'.repeat(64), otp: '333333' }), '333333');
    expect(body.status).toBe(true);
    expect(warn.mock.calls.some(([m]) => /ENCRYPT_PASSWORD likely differs/.test(m))).toBe(true);
  });

  it('still rejects a wrong code when a legacy plain field exists', async () => {
    const { body } = await check(record({ otpHash: 'f'.repeat(64), otp: '333333' }), '444444');
    expect(body.status).toBe(false);
  });
});

describe('OTP expiry across clocks', () => {
  const record = (extra) => ({ email: EMAIL, ...extra });
  const check = async (stored, otp, otpAgeMs) => {
    vi.spyOn(OtpStore, 'aggregate').mockResolvedValue([{ ...stored, otpAgeMs }]);
    vi.spyOn(OtpStore, 'findOneAndUpdate').mockResolvedValue({ _id: 'x', otpFailedCount: 1 });
    vi.spyOn(OtpStore, 'updateOne').mockResolvedValue({});
    const res = fakeRes();
    await base.checkOtp({ body: { email: EMAIL, otp } }, res);
    return res.body;
  };
  const tenMin = 10 * 60 * 1000;

  it('accepts a fresh code when only the DB clock says it is old (old email service clock behind)', async () => {
    const body = await check(record({ otpHash: otpHash.hashOTP(EMAIL, '555555'), expiresAt: new Date() }), '555555', tenMin);
    expect(body.status).toBe(true);
  });

  it('accepts a fresh code when only this server clock says it is old', async () => {
    const body = await check(record({ otpHash: otpHash.hashOTP(EMAIL, '555555'), expiresAt: new Date(Date.now() - tenMin) }), '555555', 1000);
    expect(body.status).toBe(true);
  });

  it('expires the code when both clocks agree it is old', async () => {
    const body = await check(record({ otpHash: otpHash.hashOTP(EMAIL, '555555'), expiresAt: new Date(Date.now() - tenMin) }), '555555', tenMin);
    expect(body).toMatchObject({ status: false, code: 'OTP_EXPIRED' });
  });
});

describe('OTP send limit', () => {
  const user = { _id: 'u1', email: EMAIL, password: 'hash' };

  beforeEach(() => {
    vi.spyOn(Users, 'findOne').mockResolvedValue(user);
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
  });

  const send = async (flag = true) => {
    const res = fakeRes();
    await base.sendmailOTPVerify({ body: { email: EMAIL, password: 'pw', flag } }, res);
    return res.body;
  };

  it('refuses to send once the window limit is reached, even with flag "first"', async () => {
    vi.spyOn(ResendCount, 'countDocuments').mockResolvedValue(Number(config.resend_count));
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
    const body = await send('first');
    expect(body.status).toBe(false);
    expect(body.msg).toMatch(/Resend Limit/);
    expect(post).not.toHaveBeenCalled();
  });

  it('counts every send, including the first', async () => {
    vi.spyOn(ResendCount, 'countDocuments').mockResolvedValue(0);
    vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
    const save = vi.spyOn(ResendCount.prototype, 'save').mockResolvedValue({});
    const body = await send('first');
    expect(body.status).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(body.token).toBeUndefined();
  });

  it('asks the email service for an admin-panel OTP and returns the expiry', async () => {
    vi.spyOn(ResendCount, 'countDocuments').mockResolvedValue(0);
    vi.spyOn(ResendCount.prototype, 'save').mockResolvedValue({});
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
    const body = await send();
    expect(post.mock.calls[0][1]).toMatchObject({ email_to: EMAIL, panel: 'admin' });
    expect(body).toMatchObject({ status: true, otpExpiryMinutes: Number(config.otp_expiry) || 5 });
    expect(body.otpDelayed).toBeUndefined();
  });

  it('treats an email-service timeout as sent but delayed (and counts it)', async () => {
    vi.spyOn(ResendCount, 'countDocuments').mockResolvedValue(0);
    const save = vi.spyOn(ResendCount.prototype, 'save').mockResolvedValue({});
    vi.spyOn(axios, 'post').mockRejectedValue(Object.assign(new Error('timeout of 20000ms exceeded'), { code: 'ECONNABORTED' }));
    const body = await send();
    expect(body).toMatchObject({ status: true, otpDelayed: true });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('reports a clear error when the email service is down (not counted)', async () => {
    vi.spyOn(ResendCount, 'countDocuments').mockResolvedValue(0);
    const save = vi.spyOn(ResendCount.prototype, 'save').mockResolvedValue({});
    vi.spyOn(axios, 'post').mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const body = await send();
    expect(body).toMatchObject({ status: false, code: 'OTP_SEND_FAILED' });
    expect(body.msg).toMatch(/couldn't send the OTP email/);
    expect(save).not.toHaveBeenCalled();
  });

  it('checkResendCount uses the same window count', async () => {
    const count = vi.spyOn(ResendCount, 'countDocuments');
    count.mockResolvedValueOnce(Number(config.resend_count) - 1);
    let res = fakeRes();
    await base.checkResendCount({ body: { email: EMAIL } }, res);
    expect(res.body.status).toBe(true);

    count.mockResolvedValueOnce(Number(config.resend_count));
    res = fakeRes();
    await base.checkResendCount({ body: { email: EMAIL } }, res);
    expect(res.body.status).toBe(false);
  });
});

describe('sendOTPVerify enumeration + lockout', () => {
  it('answers an unknown email exactly like a wrong password', async () => {
    const LoginAttempts = require('../models/login_attempts');
    vi.spyOn(LoginAttempts.prototype, 'save').mockResolvedValue({});
    vi.spyOn(LoginAttempts, 'countDocuments').mockResolvedValue(1);
    const find = vi.spyOn(Users, 'findOne');
    const compare = vi.spyOn(bcrypt, 'compare').mockResolvedValue(false);

    find.mockResolvedValueOnce(null);
    let res = fakeRes();
    await base.sendmailOTPVerify({ body: { email: 'nobody@payflow.local', password: 'pw' } }, res);
    const unknown = res.body;

    find.mockResolvedValueOnce({ _id: 'u1', email: EMAIL, password: 'hash' });
    res = fakeRes();
    await base.sendmailOTPVerify({ body: { email: EMAIL, password: 'wrong' } }, res);
    const wrong = res.body;

    expect(unknown).toEqual(wrong);
    expect(wrong).toMatchObject({ status: false, msg: 'Wrong password' });
    expect(compare).toHaveBeenCalledTimes(2); // timing: bcrypt runs for unknown emails too
  });

  it('locks the account after the max failed passwords', async () => {
    const LoginAttempts = require('../models/login_attempts');
    vi.spyOn(LoginAttempts.prototype, 'save').mockResolvedValue({});
    vi.spyOn(LoginAttempts, 'countDocuments').mockResolvedValue(Number(config.loginMaxAttempts));
    vi.spyOn(Users, 'findOne').mockResolvedValue({ _id: 'u1', email: EMAIL, password: 'hash' });
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(false);
    const lock = vi.spyOn(Users, 'updateOne').mockResolvedValue({});
    const res = fakeRes();
    await base.sendmailOTPVerify({ body: { email: EMAIL, password: 'wrong' }, headers: {} }, res);
    expect(res.body.msg).toBe('Invalid login attempts');
    expect(lock.mock.calls[0][1]).toMatchObject({ locked: true });
  });
});

describe('refresh-token rotation', () => {
  const claims = { id: 'u1', first_name: 'A', email: EMAIL, role: 'admin' };
  let oldRefresh;
  let oldExp;

  beforeEach(() => {
    oldExp = Math.floor(Date.now() / 1000) + 600;
    oldRefresh = cryptoService.encrypt(jwt.sign({ ...claims, exp: oldExp }, config.JWT_KEY));
    vi.spyOn(Users, 'updateOne').mockResolvedValue({});
    // refreshToken now checks the account is still active (not suspended).
    vi.spyOn(Users, 'findById').mockReturnValue({ lean: async () => ({ _id: 'u1', status: true }) });
  });

  it('suspended account → 403 ACCOUNT_INACTIVE and its sessions are revoked', async () => {
    Users.findById.mockReturnValue({ lean: async () => ({ _id: 'u1', status: false }) });
    const revoke = vi.spyOn(SessionService, 'revokeActiveSessions').mockResolvedValue({});
    const rotate = vi.spyOn(SessionService, 'rotateSession');
    const res = await refresh();
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ACCOUNT_INACTIVE');
    expect(revoke).toHaveBeenCalledWith('u1', 'USER_SUSPENDED');
    expect(rotate).not.toHaveBeenCalled();
  });

  it('deleted account (even with status true) → 403 ACCOUNT_INACTIVE, sessions revoked', async () => {
    Users.findById.mockReturnValue({ lean: async () => ({ _id: 'u1', status: true, is_deleted: true }) });
    const revoke = vi.spyOn(SessionService, 'revokeActiveSessions').mockResolvedValue({});
    const rotate = vi.spyOn(SessionService, 'rotateSession');
    const res = await refresh();
    expect(res.statusCode).toBe(403);
    expect(res.body.code).toBe('ACCOUNT_INACTIVE');
    expect(revoke).toHaveBeenCalled();
    expect(rotate).not.toHaveBeenCalled();
  });

  const refresh = async () => {
    const res = fakeRes();
    await users.refreshToken({ cookies: { refreshToken: oldRefresh }, headers: {} }, res);
    return res;
  };

  it('rotates both tokens, keeps the original expiry, and returns no token in the body', async () => {
    const rotate = vi.spyOn(SessionService, 'rotateSession').mockImplementation(async (o, s, r) => ({ status: 'rotated', session: { sessionToken: s, refreshToken: r } }));
    const res = await refresh();

    expect(res.body).toEqual({ status: true, message: 'Token refreshed successfully' });
    const [, newSession, newRefresh] = rotate.mock.calls[0];
    expect(newRefresh).not.toBe(oldRefresh);
    const decoded = jwt.decode(cryptoService.decrypt(newRefresh));
    expect(decoded.exp).toBe(oldExp);
    expect(Object.values(res.cookies)).toEqual(expect.arrayContaining([newSession, newRefresh]));
  });

  it('within the grace window, re-sends the session\'s current tokens', async () => {
    vi.spyOn(SessionService, 'rotateSession').mockResolvedValue({ status: 'grace', session: { sessionToken: 'cur-s', refreshToken: 'cur-r' } });
    const res = await refresh();
    expect(res.body.status).toBe(true);
    expect(Object.values(res.cookies)).toEqual(expect.arrayContaining(['cur-s', 'cur-r']));
  });

  it.each(['reused', 'invalid'])('%s token → 401 SESSION_EXPIRED', async (status) => {
    vi.spyOn(SessionService, 'rotateSession').mockResolvedValue({ status });
    const res = await refresh();
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('SESSION_EXPIRED');
  });
});

describe('SessionService.rotateSession', () => {
  it('detects reuse after the grace window and revokes the session', async () => {
    vi.spyOn(UserSession, 'findOneAndUpdate').mockResolvedValue(null);
    vi.spyOn(UserSession, 'findOne').mockResolvedValue({
      _id: 's1', refreshRotatedAt: new Date(Date.now() - 60 * 1000), lastActivity: new Date()
    });
    const revoke = vi.spyOn(UserSession, 'updateOne').mockResolvedValue({});
    const out = await SessionService.rotateSession('old', 'ns', 'nr');
    expect(out.status).toBe('reused');
    expect(revoke.mock.calls[0][1].$set.revokeReason).toBe('REFRESH_TOKEN_REUSE');
  });

  it('allows the old token inside the grace window', async () => {
    vi.spyOn(UserSession, 'findOneAndUpdate').mockResolvedValue(null);
    const session = { _id: 's1', refreshRotatedAt: new Date(Date.now() - 5 * 1000), lastActivity: new Date() };
    vi.spyOn(UserSession, 'findOne').mockResolvedValue(session);
    const out = await SessionService.rotateSession('old', 'ns', 'nr');
    expect(out).toEqual({ status: 'grace', session });
  });

  it('rotation requires an active, unexpired, non-idle session', async () => {
    const fou = vi.spyOn(UserSession, 'findOneAndUpdate').mockResolvedValue({ _id: 's1' });
    await SessionService.rotateSession('old', 'ns', 'nr');
    const [filter, update] = fou.mock.calls[0];
    expect(filter).toMatchObject({ refreshToken: 'old', isActive: true });
    expect(filter.expiresAt.$gt).toBeInstanceOf(Date);
    expect(filter.lastActivity.$gt).toBeInstanceOf(Date);
    expect(update.$set).toMatchObject({ sessionToken: 'ns', refreshToken: 'nr', previousRefreshToken: 'old' });
  });
});

describe('crypto settings', () => {
  it('bcrypt cost defaults to 12', () => {
    expect(config.bcrypt_rounds).toBe(12);
  });

  it('auth middleware rejects a JWT signed with another algorithm', async () => {
    const verifyToken = require('../middleware/auth');
    const none = jwt.sign({ id: 'u1' }, null, { algorithm: 'none' });
    const res = fakeRes();
    const next = vi.fn();
    await verifyToken({ headers: {}, cookies: { auth_token: cryptoService.encrypt(none) }, signedCookies: {} }, res, next);
    expect(next).not.toHaveBeenCalled();
  });
});
