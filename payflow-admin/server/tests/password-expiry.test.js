/**
 * Password expiry policy
 *
 * 1. Expiry is counted from the moment the password is set (not server start),
 *    config.password_expiry_days (default 15) for every role.
 * 2. Missing or beyond-policy expiries (old 2050 admin exemption, old 90-day
 *    dates) are reset to a fresh window at login, not treated as expired.
 * 3. Warning starts config.password_expiry_warning_days (default 5) before.
 * 4. Change password applies the same expiry to admins (no 2050 exemption).
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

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

let pe;
let config;
let users;
let Users;
let PasswordHistory;
let AdminLogs;
let SessionService;
let UserSession;
let bcrypt;

const DAY = 24 * 60 * 60 * 1000;

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  globalThis.generateOrderReports = () => {};
  config = require('../config');
  pe = require('../utils/passwordExpiry');
  Users = require('../models/user_management');
  PasswordHistory = require('../models/passwordHistory');
  AdminLogs = require('../models/adminLogs');
  SessionService = require('../services/sessionService');
  UserSession = require('../models/user_session');
  bcrypt = require('bcryptjs');
  users = require('../controllers/users');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('policy defaults', () => {
  it('15-day expiry, 5-day warning', () => {
    expect(config.password_expiry_days).toBe(15);
    expect(config.password_expiry_warning_days).toBe(5);
  });
});

describe('newPasswordExpiry', () => {
  it('is 15 days from the moment it is called, not from module load', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-01T10:00:00Z'));
    expect(pe.newPasswordExpiry().toISOString()).toBe('2026-11-16T10:00:00.000Z');
    vi.setSystemTime(new Date('2027-03-01T10:00:00Z'));
    expect(pe.newPasswordExpiry().toISOString()).toBe('2027-03-16T10:00:00.000Z');
  });
});

describe('needsExpiryReset / isExpired', () => {
  const now = new Date('2026-11-01T00:00:00Z');
  it('resets missing, invalid and beyond-policy dates', () => {
    expect(pe.needsExpiryReset(undefined, now)).toBe(true);
    expect(pe.needsExpiryReset('not a date', now)).toBe(true);
    expect(pe.needsExpiryReset('2050-01-01', now)).toBe(true);
    expect(pe.needsExpiryReset(new Date(now.getTime() + 80 * DAY), now)).toBe(true);
  });
  it('keeps a date within policy, including past ones', () => {
    expect(pe.needsExpiryReset(new Date(now.getTime() + 10 * DAY), now)).toBe(false);
    expect(pe.needsExpiryReset(new Date(now.getTime() - 1 * DAY), now)).toBe(false);
  });
  it('is expired only after the date', () => {
    expect(pe.isExpired(new Date(now.getTime() - 1000), now)).toBe(true);
    expect(pe.isExpired(new Date(now.getTime() + 1000), now)).toBe(false);
    expect(pe.isExpired(undefined, now)).toBe(false);
  });
});

describe('passwordStatus', () => {
  const now = new Date('2026-11-01T00:00:00Z');
  it.each([
    [10, false], [6, false], [5, true], [1, true],
  ])('%i days left → warn %s', (days, warn) => {
    const s = pe.passwordStatus(new Date(now.getTime() + days * DAY), now);
    expect(s.daysLeft).toBe(days);
    expect(s.warn).toBe(warn);
    expect(s.expired).toBe(false);
  });
  it('rounds part-days up and flags expired', () => {
    expect(pe.passwordStatus(new Date(now.getTime() + 2 * 60 * 60 * 1000), now).daysLeft).toBe(1);
    expect(pe.passwordStatus(new Date(now.getTime() - 1000), now)).toMatchObject({ expired: true, warn: false, daysLeft: 0 });
  });
});

function fakeRes() {
  const res = { statusCode: 200, body: undefined, cookie: vi.fn() };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

describe('GET /auth/password-status', () => {
  it('returns days left for the logged-in user', async () => {
    vi.spyOn(Users, 'findById').mockReturnValue({ lean: async () => ({ passwordExpiration: new Date(Date.now() + 3 * DAY + 1000) }) });
    const res = fakeRes();
    await users.passwordStatus({ user: { id: 'u1' } }, res);
    expect(res.body).toMatchObject({ status: true, daysLeft: 4, warn: true });
  });
});

describe('change password sets the policy expiry for admins too', () => {
  it('no 2050 exemption', async () => {
    vi.spyOn(Users, 'findById').mockResolvedValue({ _id: { toString: () => 'me' }, email: 'me@example.com', password: 'hash' });
    vi.spyOn(Users, 'findOne').mockResolvedValue({ _id: 'me', role: 'admin', email: 'me@example.com' });
    const update = vi.spyOn(Users, 'updateOne').mockResolvedValue({});
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    vi.spyOn(PasswordHistory, 'findOne').mockResolvedValue(null);
    vi.spyOn(PasswordHistory.prototype, 'save').mockResolvedValue({});
    vi.spyOn(AdminLogs, 'addLogs').mockResolvedValue({});
    vi.spyOn(UserSession, 'findOne').mockResolvedValue(null);
    vi.spyOn(SessionService, 'revokeActiveSessions').mockResolvedValue(0);

    const STRONG = 'PayFlow#Blue-Harbour-2026';
    const before = Date.now();
    const res = fakeRes();
    await users.changePasswordLink({ body: { currentPassword: 'x', password: STRONG, confirmpassword: STRONG }, user: { id: 'me' }, headers: {}, cookies: {}, signedCookies: {} }, res);

    expect(res.body.status).toBe(true);
    const exp = update.mock.calls[0][1].passwordExpiration.getTime();
    expect(exp).toBeGreaterThanOrEqual(before + 15 * DAY);
    expect(exp).toBeLessThan(before + 15 * DAY + 60 * 1000);
  });
});
