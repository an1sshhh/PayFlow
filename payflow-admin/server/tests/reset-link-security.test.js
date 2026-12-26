/**
 * Password reset / merchant set-password link hardening
 *
 * 1. Admin reset links carry a random token; only its SHA-256 is stored and
 *    the link is no longer the record's ObjectId.
 * 2. Verify + change look up by token hash and require an unexpired record.
 * 3. A link is single-use, but a rejected (weak / reused) password does not
 *    burn it. All sessions are revoked after an admin reset.
 * 4. Merchant set-password needs a valid link token (not the merchant id),
 *    enforces the password policy, and verify never returns the record.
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

let users;
let resetToken;
let UserReset;
let MerchantReset;
let Users;
let MerchantLogin;
let PasswordHistory;
let MrtPasswordHistory;
let SessionService;
let AdminLogs;
let axios;

const STRONG = 'PayFlow#Blue-Harbour-2026';
const EMAIL = 'admin@payflow.local';
const MERCHANT_EMAIL = 'merchant@example.com';

// ── in-memory collections ───────────────────────────────────────────────────
let stores;

function matches(doc, filter) {
  return Object.entries(filter).every(([k, v]) => {
    const actual = doc[k];
    if (v && typeof v === 'object' && !(v instanceof Date) && '$gt' in v) {
      return actual instanceof Date && actual.getTime() > v.$gt.getTime();
    }
    return String(actual) === String(v);
  });
}

function fakeCollection(Model, name) {
  vi.spyOn(Model, 'findOne').mockImplementation(async (f) => stores[name].find((d) => matches(d, f)) || null);
  vi.spyOn(Model, 'findOneAndDelete').mockImplementation(async (f) => {
    const i = stores[name].findIndex((d) => matches(d, f));
    return i === -1 ? null : stores[name].splice(i, 1)[0];
  });
  vi.spyOn(Model, 'deleteOne').mockImplementation(async (f) => {
    const i = stores[name].findIndex((d) => matches(d, f));
    if (i !== -1) stores[name].splice(i, 1);
    return {};
  });
  vi.spyOn(Model, 'updateOne').mockResolvedValue({});
  vi.spyOn(Model.prototype, 'save').mockImplementation(async function () {
    const doc = { ...this.toObject() };
    stores[name].push(doc);
    return doc;
  });
}

function fakeRes() {
  const res = { body: undefined };
  res.status = () => res;
  res.send = (b) => { res.body = b; return res; };
  res.success = (data, message) => res.send({ success: true, message });
  res.error = (message) => res.send({ success: false, message });
  return res;
}

async function call(handler, req) {
  const res = fakeRes();
  await handler({ headers: {}, ...req }, res);
  return res.body;
}

const minutes = (m) => new Date(Date.now() + m * 60 * 1000);

function seedAdminLink({ expiresAt = minutes(15) } = {}) {
  const { token, tokenHash } = resetToken.generateResetToken();
  stores.user_reset.push({ _id: 'r1', email: EMAIL, token: tokenHash, expiresAt });
  return token;
}

function seedMerchantLink({ expiresAt = minutes(600) } = {}) {
  const { token, tokenHash } = resetToken.generateResetToken();
  stores.merchant_reset.push({ _id: 'm1', email: MERCHANT_EMAIL, token: tokenHash, expiresAt });
  return token;
}

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  // See otp-login-security.test.js: stray process.on('message') handler.
  globalThis.generateOrderReports = () => {};
  resetToken = require('../services/resetToken');
  UserReset = require('../models/user_reset_password');
  MerchantReset = require('../models/merchant_reset_password');
  Users = require('../models/user_management');
  MerchantLogin = require('../models/merchant_login');
  PasswordHistory = require('../models/passwordHistory');
  MrtPasswordHistory = require('../models/merchantPasswordHistory');
  SessionService = require('../services/sessionService');
  AdminLogs = require('../models/adminLogs');
  axios = require('axios');
  users = require('../controllers/users');
});

beforeEach(() => {
  stores = { user_reset: [], merchant_reset: [] };
  fakeCollection(UserReset, 'user_reset');
  fakeCollection(MerchantReset, 'merchant_reset');
  vi.spyOn(Users, 'findOne').mockResolvedValue({ _id: 'u1', email: EMAIL, name: 'Admin', role: 'admin' });
  vi.spyOn(Users, 'updateOne').mockResolvedValue({});
  vi.spyOn(MerchantLogin, 'updateOne').mockResolvedValue({});
  vi.spyOn(MerchantLogin, 'findOne').mockResolvedValue({ name: 'Asha', last_name: 'Rao', email: MERCHANT_EMAIL });
  vi.spyOn(MerchantLogin, 'findById').mockResolvedValue({ _id: 'ml1', email: MERCHANT_EMAIL, password: 'hash' });
  vi.spyOn(PasswordHistory, 'findOne').mockResolvedValue(null);
  vi.spyOn(PasswordHistory, 'updateOne').mockResolvedValue({});
  vi.spyOn(PasswordHistory.prototype, 'save').mockResolvedValue({});
  vi.spyOn(MrtPasswordHistory, 'findOne').mockResolvedValue(null);
  vi.spyOn(MrtPasswordHistory, 'updateOne').mockResolvedValue({});
  vi.spyOn(MrtPasswordHistory.prototype, 'save').mockResolvedValue({});
  vi.spyOn(SessionService, 'deactivateAllUserSessions').mockResolvedValue({});
  vi.spyOn(AdminLogs, 'addLogs').mockResolvedValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('admin reset link issue', () => {
  it('emails a random token and stores only its hash', async () => {
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
    await call(users.resetLink, { params: { id: EMAIL } });

    const link = post.mock.calls[0][1].data.configlocation;
    const token = link.split('/auth/reset-password/')[1];
    expect(token).toMatch(/^[a-f0-9]{64}$/);

    const stored = stores.user_reset[0];
    expect(stored.token).toBe(resetToken.hashResetToken(token));
    expect(stored.token).not.toBe(token);
    expect(String(stored._id)).not.toBe(token);
  });
});

describe('admin verify / change', () => {
  it('rejects ObjectId-style and unknown ids', async () => {
    seedAdminLink();
    for (const id of ['64b7f0c2a1b2c3d4e5f60718', 'a'.repeat(64), '', undefined]) {
      const body = await call(users.verifyPasswordLink, { params: { id } });
      expect(body.status).toBe(false);
    }
  });

  it('accepts a live token and rejects an expired one', async () => {
    const live = seedAdminLink();
    expect((await call(users.verifyPasswordLink, { params: { id: live } })).status).toBe(true);

    stores.user_reset = [];
    const expired = seedAdminLink({ expiresAt: minutes(-1) });
    expect((await call(users.verifyPasswordLink, { params: { id: expired } })).status).toBe(false);
  });

  it('a weak password does not burn the link', async () => {
    const token = seedAdminLink();
    const weak = await call(users.changeForgotPasswordLink, { body: { id: token, password: 'short', confirmpassword: 'short' } });
    expect(weak.success).not.toBe(true);
    expect(stores.user_reset).toHaveLength(1);
  });

  it('mismatched passwords get an answer (used to hang)', async () => {
    const token = seedAdminLink();
    const body = await call(users.changeForgotPasswordLink, { body: { id: token, password: STRONG, confirmpassword: STRONG + 'x' } });
    expect(body.msg).toMatch(/do not match/);
  });

  it('works once, then the link is dead; sessions are revoked', async () => {
    const token = seedAdminLink();
    const first = await call(users.changeForgotPasswordLink, { body: { id: token, password: STRONG, confirmpassword: STRONG } });
    expect(first.success).toBe(true);
    expect(Users.updateOne).toHaveBeenCalledTimes(1);
    expect(SessionService.deactivateAllUserSessions).toHaveBeenCalledWith('u1');

    const second = await call(users.changeForgotPasswordLink, { body: { id: token, password: STRONG, confirmpassword: STRONG } });
    expect(second.success).toBe(false);
    expect(Users.updateOne).toHaveBeenCalledTimes(1);
  });
});

describe('merchant set-password link', () => {
  it('rejects the merchant database id (old link format)', async () => {
    seedMerchantLink();
    const body = await call(users.changeMerchantPasswordLink, { body: { id: '64b7f0c2a1b2c3d4e5f60718', password: STRONG, confirmpassword: STRONG } });
    expect(body.status).toBe(false);
    expect(MerchantLogin.updateOne).not.toHaveBeenCalled();
  });

  it('verify returns only a status, never the record', async () => {
    const token = seedMerchantLink();
    const body = await call(users.verifyMerchantPasswordLink, { params: { id: token } });
    expect(body).toEqual({ status: true });
  });

  it('enforces the password policy', async () => {
    const token = seedMerchantLink();
    const body = await call(users.changeMerchantPasswordLink, { body: { id: token, password: 'abc123', confirmpassword: 'abc123' } });
    expect(body.status).toBe(false);
    expect(MerchantLogin.updateOne).not.toHaveBeenCalled();
    expect(stores.merchant_reset).toHaveLength(1);
  });

  it('works once with a valid token', async () => {
    const token = seedMerchantLink();
    const first = await call(users.changeMerchantPasswordLink, { body: { id: token, password: STRONG, confirmpassword: STRONG } });
    expect(first.status).toBe(true);
    const second = await call(users.changeMerchantPasswordLink, { body: { id: token, password: STRONG, confirmpassword: STRONG } });
    expect(second.status).toBe(false);
    expect(MerchantLogin.updateOne).toHaveBeenCalledTimes(1);
  });

  it('expired links are refused', async () => {
    const token = seedMerchantLink({ expiresAt: minutes(-1) });
    const body = await call(users.changeMerchantPasswordLink, { body: { id: token, password: STRONG, confirmpassword: STRONG } });
    expect(body.status).toBe(false);
  });
});
