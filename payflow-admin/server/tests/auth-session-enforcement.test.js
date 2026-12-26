/**
 * Session enforcement on /api/auth and change-password hardening
 *
 * 1. validateSession runs before the /api/auth router (so idle / revoked
 *    sessions can't change the password or manage sessions).
 * 2. Public auth paths stay reachable with a stale cookie.
 * 3. changePasswordLink uses the JWT user only (body.id ignored) and logs out
 *    every other session, keeping the current one.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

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

let validateSession;
let SessionService;
let users;
let Users;
let UserSession;
let PasswordHistory;
let AdminLogs;
let bcrypt;

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  globalThis.generateOrderReports = () => {};
  SessionService = require('../services/sessionService');
  validateSession = require('../middleware/sessionValidator');
  Users = require('../models/user_management');
  UserSession = require('../models/user_session');
  PasswordHistory = require('../models/passwordHistory');
  AdminLogs = require('../models/adminLogs');
  bcrypt = require('bcryptjs');
  users = require('../controllers/users');
});

afterEach(() => vi.restoreAllMocks());

function fakeRes() {
  const res = { statusCode: 200, body: undefined, cookie: vi.fn(), clearCookie: vi.fn() };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.send = (b) => { res.body = b; return res; };
  return res;
}

describe('app.js mount order', () => {
  it('runs validateSession before the /api/auth router', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    const guard = src.indexOf("app.use('/api/auth', validateSession)");
    const router = src.indexOf("app.use('/api/auth', authRouter)");
    expect(guard).toBeGreaterThan(-1);
    expect(router).toBeGreaterThan(guard);
  });
});

describe('validateSession on /api/auth', () => {
  const run = async (originalUrl, subPath) => {
    const next = vi.fn();
    const res = fakeRes();
    await validateSession(
      { originalUrl, path: subPath, method: 'POST', headers: {}, cookies: { auth_token: 'stale-token' }, signedCookies: {} },
      res,
      next
    );
    return { next, res };
  };

  beforeEach(() => {
    vi.spyOn(SessionService, 'validateAndTouchSession').mockResolvedValue(false);
  });

  it('blocks change-password on an idle / revoked session', async () => {
    const { next, res } = await run('/api/auth/update/password', '/update/password');
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body.code).toBe('SESSION_EXPIRED');
  });

  it('blocks session management on an idle / revoked session', async () => {
    const { next } = await run('/api/auth/sessions/revoke-all', '/sessions/revoke-all');
    expect(next).not.toHaveBeenCalled();
  });

  it.each([
    ['/api/auth/login', '/login'],
    ['/api/auth/refresh-token', '/refresh-token'],
    ['/api/auth/logout', '/logout'],
    ['/api/auth/update/forgotpassword', '/update/forgotpassword'],
    ['/api/auth/update/password/verify/abc', '/update/password/verify/abc'],
    ['/api/auth/update/merchantpassword', '/update/merchantpassword'],
    ['/api/auth/update/merchantpassword/verify/abc', '/update/merchantpassword/verify/abc'],
    ['/api/auth/user/reset/a@b.com', '/user/reset/a@b.com'],
  ])('lets public path %s through with a stale cookie', async (url, sub) => {
    const { next } = await run(url, sub);
    expect(next).toHaveBeenCalled();
    expect(SessionService.validateAndTouchSession).not.toHaveBeenCalled();
  });
});

describe('changePasswordLink', () => {
  const STRONG = 'Vernost#Blue-Harbour-2026';
  let findById;
  let updateOne;
  let revoke;

  beforeEach(() => {
    findById = vi.spyOn(Users, 'findById').mockImplementation(async (q) => ({
      _id: { toString: () => String(q._id) }, email: `${q._id}@example.com`, password: 'hash'
    }));
    vi.spyOn(Users, 'findOne').mockResolvedValue({ _id: 'me', role: 'admin', email: 'me@example.com' });
    updateOne = vi.spyOn(Users, 'updateOne').mockResolvedValue({});
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    vi.spyOn(PasswordHistory, 'findOne').mockResolvedValue(null);
    vi.spyOn(PasswordHistory.prototype, 'save').mockResolvedValue({});
    vi.spyOn(AdminLogs, 'addLogs').mockResolvedValue({});
    vi.spyOn(UserSession, 'findOne').mockResolvedValue({ _id: 'current-session' });
    revoke = vi.spyOn(SessionService, 'revokeActiveSessions').mockResolvedValue(2);
  });

  const change = async (body, user = { id: 'me' }) => {
    const res = fakeRes();
    await users.changePasswordLink(
      { body, user, headers: {}, cookies: { auth_token: 'tok' }, signedCookies: {} },
      res
    );
    return res.body;
  };

  it('ignores body.id and changes only the logged-in user', async () => {
    const body = await change({ id: 'victim', currentPassword: 'x', password: STRONG, confirmpassword: STRONG });
    expect(body.status).toBe(true);
    expect(findById.mock.calls[0][0]._id).toBe('me');
    expect(updateOne.mock.calls[0][0].email).toBe('me@example.com');
  });

  it('logs out other sessions but keeps the current one', async () => {
    await change({ currentPassword: 'x', password: STRONG, confirmpassword: STRONG });
    expect(revoke).toHaveBeenCalledWith('me', 'PASSWORD_CHANGED', 'current-session');
  });

  it('rejects a missing current password', async () => {
    bcrypt.compare.mockRestore();
    const body = await change({ password: STRONG, confirmpassword: STRONG });
    expect(body.status).toBe(false);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('answers mismatched passwords instead of hanging', async () => {
    const body = await change({ currentPassword: 'x', password: STRONG, confirmpassword: 'other' });
    expect(body).toMatchObject({ status: false, msg: 'Passwords do not match' });
  });

  it('refuses when there is no JWT user', async () => {
    const body = await change({ id: 'victim', currentPassword: 'x', password: STRONG, confirmpassword: STRONG }, null);
    expect(body.status).toBe(false);
    expect(findById).not.toHaveBeenCalled();
  });
});
