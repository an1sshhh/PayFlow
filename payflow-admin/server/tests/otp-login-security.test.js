/**
 * Login MFA hardening
 *
 * 1. checkOtp cannot be pointed at another collection and rejects missing /
 *    malformed OTPs (previously `undefined == undefined` logged anyone in).
 * 2. A correct OTP returns a one-time otpTicket (never session tokens) and is
 *    burned, so it cannot be replayed.
 * 3. Five wrong guesses burn the OTP; expired OTPs are refused.
 * 4. /auth/login refuses to create a session without a valid ticket, and a
 *    ticket can only be used once.
 * 5. Model names from requests cannot traverse out of server/models.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

let base;
let users;
let OtpStore;
let loginTicket;
let modelLoader;

// base.controller pulls in modules with load-time side effects (child-process
// message handlers, schedulers). Stub them so importing it is side-effect free,
// same as activity-create-document.test.js.
vi.mock('../models/merchant_bin_config', () => {
  function MockMerchantBinConfig() {}
  MockMerchantBinConfig.syncIndexes = vi.fn().mockResolvedValue({});
  MockMerchantBinConfig.findOneAndUpdate = vi.fn().mockResolvedValue({});
  MockMerchantBinConfig.findOneAndDelete = vi.fn().mockResolvedValue(null);
  MockMerchantBinConfig.deleteOne = vi.fn().mockResolvedValue({});
  return MockMerchantBinConfig;
});
vi.mock('../controllers/funnel_report_scheduler.controller', () => ({
  refreshFunnelSchedules: vi.fn().mockResolvedValue({}),
}));

// ── in-memory stand-in for the otp_store collection ─────────────────────────
let docs;

const same = (a, b) => (a instanceof Date || b instanceof Date)
  ? (a instanceof Date && b instanceof Date && a.getTime() === b.getTime())
  : a === b;

function matches(doc, filter) {
  return Object.entries(filter).every(([k, v]) => {
    const actual = doc[k];
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('$gt' in v) return actual != null && +actual > +v.$gt;
      if ('$lt' in v) return (actual ?? 0) < v.$lt;
      if ('$ne' in v) return !same(actual, v.$ne);
    }
    return same(actual, v);
  });
}

function applyUpdate(doc, update) {
  for (const [k, v] of Object.entries(update.$set || {})) doc[k] = v;
  for (const [k, v] of Object.entries(update.$inc || {})) doc[k] = (doc[k] || 0) + v;
  for (const k of Object.keys(update.$unset || {})) delete doc[k];
  for (const k of Object.keys(update.$currentDate || {})) doc[k] = new Date();
}

function installFakeStore() {
  vi.spyOn(OtpStore, 'findOne').mockImplementation((filter) => {
    const found = docs.find((d) => matches(d, filter));
    const result = found ? { ...found } : null;
    return { lean: async () => result, then: (r) => r(result) };
  });
  // checkOtp reads the record with an aggregate so the OTP age is computed by
  // the database clock: [$match, $limit, $addFields { otpAgeMs }].
  vi.spyOn(OtpStore, 'aggregate').mockImplementation(async (pipeline) => {
    const match = (pipeline.find((st) => st.$match) || {}).$match || {};
    const found = docs.find((d) => matches(d, match));
    if (!found) return [];
    return [{ ...found, otpAgeMs: Date.now() - new Date(found.expiresAt).getTime() }];
  });
  vi.spyOn(OtpStore, 'exists').mockImplementation(async (filter) =>
    docs.some((d) => matches(d, filter)) ? { _id: 'x' } : null);
  vi.spyOn(OtpStore, 'findOneAndUpdate').mockImplementation(async (filter, update, opts) => {
    const d = docs.find((x) => matches(x, filter));
    if (!d) return null;
    const before = { ...d };
    applyUpdate(d, update);
    return opts && opts.new ? { ...d } : before;
  });
  vi.spyOn(OtpStore, 'updateOne').mockImplementation(async (filter, update, opts) => {
    let d = docs.find((x) => matches(x, filter));
    if (!d && opts && opts.upsert) { d = { ...filter }; docs.push(d); }
    if (d) applyUpdate(d, update);
    return { modifiedCount: d ? 1 : 0 };
  });
}

function fakeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (b) => { res.body = b; return res; };
  return res;
}

async function callCheckOtp(body) {
  const res = fakeRes();
  await base.checkOtp({ body }, res);
  return res.body;
}

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  OtpStore = require('../models/otp_store');
  loginTicket = require('../services/loginTicket');
  modelLoader = require('../utils/modelLoader');
  base = require('../controllers/base.controller');
  users = require('../controllers/users');
});

beforeEach(() => {
  docs = [];
  installFakeStore();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const EMAIL = 'admin@payflow.local';
const issueOtp = (otp = '123456', issuedAt = new Date()) =>
  docs.push({ email: EMAIL, otp, expiresAt: issuedAt });

describe('checkOtp — bypass attempts', () => {
  it('rejects a request with no OTP even if it names another model', async () => {
    const body = await callCheckOtp({ email: EMAIL, model: 'user_management' });
    expect(body.status).toBe(false);
    expect(body.token).toBeUndefined();
    expect(body.otpTicket).toBeUndefined();
  });

  it('rejects null / non-6-digit / object OTPs', async () => {
    issueOtp();
    for (const otp of [null, '', '12345', '1234567', 'abcdef', { $ne: 'x' }]) {
      const body = await callCheckOtp({ email: EMAIL, otp });
      expect(body.status).toBe(false);
    }
  });

  it('rejects when no OTP was issued for the email', async () => {
    const body = await callCheckOtp({ email: EMAIL, otp: '123456' });
    expect(body.status).toBe(false);
  });
});

describe('checkOtp — normal use', () => {
  it('returns a one-time ticket, never session tokens, and burns the OTP', async () => {
    issueOtp('654321');
    const body = await callCheckOtp({ email: EMAIL, otp: '654321' });
    expect(body.status).toBe(true);
    expect(body.otpTicket).toMatch(/^[a-f0-9]{64}$/);
    expect(body.token).toBeUndefined();

    // Replay of the same OTP fails.
    const replay = await callCheckOtp({ email: EMAIL, otp: '654321' });
    expect(replay.status).toBe(false);
  });

  it('refuses an expired OTP', async () => {
    issueOtp('111111', new Date(Date.now() - 6 * 60 * 1000));
    const body = await callCheckOtp({ email: EMAIL, otp: '111111' });
    expect(body).toMatchObject({ status: false, code: 'OTP_EXPIRED', msg: 'This OTP has expired. Please request a new one.' });
  });

  it('burns the OTP after 5 wrong guesses', async () => {
    issueOtp('222222');
    for (let i = 0; i < 4; i++) {
      const b = await callCheckOtp({ email: EMAIL, otp: '000000' });
      expect(b.status).toBe(false);
      expect(b.remainingAttempts).toBe(4 - i);
    }
    const fifth = await callCheckOtp({ email: EMAIL, otp: '000000' });
    expect(fifth.msg).toMatch(/Too many incorrect attempts/);

    // Even the right code no longer works.
    const right = await callCheckOtp({ email: EMAIL, otp: '222222' });
    expect(right.status).toBe(false);
  });

  it('parallel guesses cannot exceed the attempt limit', async () => {
    issueOtp('555555');
    const results = await Promise.all(
      Array.from({ length: 20 }, () => callCheckOtp({ email: EMAIL, otp: '000000' }))
    );
    const counted = results.filter((b) => b.msg === 'Invalid OTP').length;
    expect(counted).toBeLessThanOrEqual(4);
    // The OTP is burned: even the right code now fails.
    expect((await callCheckOtp({ email: EMAIL, otp: '555555' })).status).toBe(false);
  });

  it('a newly issued OTP starts with a fresh attempt count', async () => {
    issueOtp('333333', new Date(Date.now() - 60 * 1000));
    for (let i = 0; i < 3; i++) await callCheckOtp({ email: EMAIL, otp: '000000' });
    // Email service overwrites otp + issue time on resend.
    Object.assign(docs[0], { otp: '444444', expiresAt: new Date() });
    const b = await callCheckOtp({ email: EMAIL, otp: '000000' });
    expect(b.remainingAttempts).toBe(4);
  });
});

describe('DEFAULT_OTP', () => {
  const PASSWORD = 'right-password';
  let config, axios, saved, post;

  beforeEach(() => {
    config = require('../config');
    axios = require('axios');
    saved = { env: config.env, default_otp: config.default_otp };
    config.env = 'SIT';
    config.default_otp = '246810';
    process.env.ENCRYPT_PASSWORD = process.env.ENCRYPT_PASSWORD || 'unit-test-key';
    const hash = require('bcryptjs').hashSync(PASSWORD, 4);
    vi.spyOn(require('../models/user_management'), 'findOne').mockResolvedValue({ email: EMAIL, password: hash, status: true });
    vi.spyOn(require('../models/resendCount').prototype, 'save').mockResolvedValue({});
    vi.spyOn(require('../models/golden_otp'), 'findOne').mockReturnValue({ lean: async () => null });
    vi.spyOn(require('../models/known_device'), 'exists').mockResolvedValue({ _id: 'x' });
    post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
  });
  afterEach(() => Object.assign(config, saved));

  const signIn = async () => {
    const res = fakeRes();
    await base.sendmailOTPVerify({ body: { email: EMAIL, password: PASSWORD }, headers: {} }, res);
    return res.body;
  };

  it('signs in with the default code and sends no email', async () => {
    expect((await signIn()).status).toBe(true);
    expect(post).not.toHaveBeenCalled();
    expect((await callCheckOtp({ email: EMAIL, otp: '111111' })).status).toBe(false);
    expect((await callCheckOtp({ email: EMAIL, otp: '246810' })).otpTicket).toMatch(/^[a-f0-9]{64}$/);
  });

  it('does not accept the default code before the password step', async () => {
    expect((await callCheckOtp({ email: EMAIL, otp: '246810' })).status).toBe(false);
  });

  it.each([['PROD', '246810'], ['UAT', '246810'], ['SIT', ''], ['SIT', '12']])(
    'emails a code when ENV=%s and DEFAULT_OTP="%s"', async (env, otp) => {
      Object.assign(config, { env, default_otp: otp });
      expect((await signIn()).status).toBe(true);
      expect(post.mock.calls[0][0]).toContain('/api/sendmailOTPVerify');
      expect(docs).toHaveLength(0);
    });
});

describe('login ticket', () => {
  it('is valid until consumed, and can only be consumed once', async () => {
    const t = await loginTicket.issueLoginTicket(EMAIL);
    expect(await loginTicket.isLoginTicketValid(EMAIL, t)).toBe(true);
    expect(await loginTicket.consumeLoginTicket(EMAIL, t)).toBe(true);
    expect(await loginTicket.consumeLoginTicket(EMAIL, t)).toBe(false);
    expect(await loginTicket.isLoginTicketValid(EMAIL, t)).toBe(false);
  });

  it('is bound to the email it was issued for', async () => {
    const t = await loginTicket.issueLoginTicket(EMAIL);
    expect(await loginTicket.isLoginTicketValid('other@example.com', t)).toBe(false);
  });

  it('rejects malformed tickets without querying', async () => {
    expect(await loginTicket.isLoginTicketValid(EMAIL, undefined)).toBe(false);
    expect(await loginTicket.isLoginTicketValid(EMAIL, { $ne: null })).toBe(false);
    expect(OtpStore.exists).not.toHaveBeenCalled();
  });
});

describe('/auth/login requires the OTP ticket', () => {
  it('does not create a session from email + password alone', async () => {
    const Users = require('../models/user_management');
    const bcrypt = require('bcryptjs');
    const user = { _id: 'u1', email: EMAIL, password: 'hash', role: 'admin', name: 'A' };
    vi.spyOn(Users, 'findOne').mockImplementation(async () => user);
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    const updateOne = vi.spyOn(Users, 'updateOne').mockResolvedValue({});

    const res = fakeRes();
    res.cookie = vi.fn();
    await users.login({ body: { email: EMAIL, password: 'pw' }, headers: { 'user-agent': 'test' } }, res);

    expect(res.body).toMatchObject({ status: false, msg: 'OTP verification required' });
    expect(res.cookie).not.toHaveBeenCalled();
    expect(updateOne).not.toHaveBeenCalled();
  });
});

describe('modelLoader', () => {
  it('rejects path traversal and odd names', () => {
    for (const bad of ['../config', '..\\config', 'a/b', 'x.js', '', null, { a: 1 }]) {
      expect(() => modelLoader.loadModel(bad)).toThrow();
    }
  });

  it('loads a real model by bare name', () => {
    expect(modelLoader.loadModel('proration')).toBeTruthy();
  });

  it('enforces an allow-list', () => {
    expect(() => modelLoader.loadAllowedModel('user_management', ['proration'])).toThrow();
    expect(modelLoader.loadAllowedModel('proration', ['proration'])).toBeTruthy();
  });
});
