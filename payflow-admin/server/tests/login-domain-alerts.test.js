/**
 * Sign-in policy
 *
 * 1. Only allowed email domains (default payflow.local, payflow.test) can sign in;
 *    lookalike domains are rejected before any DB lookup.
 * 2. Sign-in initiated sends LOGIN_INITIATED for a known device and
 *    NEW_DEVICE_LOGIN for a new one, with client-supplied values HTML-escaped.
 * 3. Suspended users (status false) cannot get an OTP or sign in.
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

let loginDomain, loginAlerts, KnownDevice, axios, base, users, Users, bcrypt, loginTicket;

beforeAll(async () => {
  loginDomain = require('../utils/loginDomain');
  loginAlerts = require('../services/loginAlerts');
  KnownDevice = require('../models/known_device');
  axios = require('axios');
  base = require('../controllers/base.controller');
  users = require('../controllers/users');
  Users = require('../models/user_management');
  bcrypt = require('bcryptjs');
  loginTicket = require('../services/loginTicket');
});

afterEach(() => vi.restoreAllMocks());

function mockRes() {
  const res = { body: undefined, statusCode: 200 };
  res.status = vi.fn(code => { res.statusCode = code; return res; });
  res.send = vi.fn(b => { res.body = b; return res; });
  res.json = vi.fn(b => { res.body = b; return res; });
  return res;
}

const req = (body, ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120.0 Safari/537.36') => ({
  body, headers: { 'user-agent': ua }, ip: '10.0.0.5',
});

describe('allowed sign-in domains', () => {
  it.each([
    ['a.b@payflow.local', true],
    ['A.B@payflow.test', true],
    [' user@payflow.local ', true],
    ['user@gmail.com', false],
    ['user@evil-payflow.local', false],
    ['user@payflow.local.attacker.io', false],
    ['user@sub.payflow.local', false],
    ['payflow.local', false],
    ['@payflow.local', false],
    [{ $ne: null }, false],
  ])('%s -> %s', (email, ok) => {
    expect(loginDomain.isAllowedLoginEmail(email)).toBe(ok);
  });

  it('message names both domains', () => {
    expect(loginDomain.loginDomainMessage()).toBe('Only @payflow.local or @payflow.test email addresses can sign in.');
  });

  it('sendOTPVerify rejects other domains without looking the user up', async () => {
    const find = vi.spyOn(Users, 'findOne');
    const res = mockRes();
    await base.sendmailOTPVerify(req({ email: 'x@gmail.com', password: 'whatever1' }), res);
    expect(res.body).toEqual({ status: false, msg: loginDomain.loginDomainMessage() });
    expect(find).not.toHaveBeenCalled();
  });

  it('/auth/login rejects other domains', async () => {
    const find = vi.spyOn(Users, 'findOne');
    const res = mockRes();
    await users.login(req({ email: 'x@payflow.local.evil.io', password: 'whatever1' }), res);
    expect(res.body.msg).toBe(loginDomain.loginDomainMessage());
    expect(find).not.toHaveBeenCalled();
  });
});

describe('sign-in alert emails', () => {
  const user = { email: 'priya.k@payflow.local', name: 'Priya K' };

  it('known device -> LOGIN_INITIATED', async () => {
    vi.spyOn(KnownDevice, 'exists').mockResolvedValue({ _id: 'x' });
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
    const r = await loginAlerts.sendLoginInitiatedAlert(user, req({}), 'dev_abc123456');
    expect(r).toEqual({ sent: true, template: 'LOGIN_INITIATED' });
    expect(post.mock.calls[0][1].tempcode).toBe('LOGIN_INITIATED');
    expect(post.mock.calls[0][1].data.firstName).toBe('Priya');
  });

  it('unknown device -> NEW_DEVICE_LOGIN', async () => {
    vi.spyOn(KnownDevice, 'exists').mockResolvedValue(null);
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
    const r = await loginAlerts.sendLoginInitiatedAlert(user, req({}), 'dev_abc123456');
    expect(r.template).toBe('NEW_DEVICE_LOGIN');
    expect(post.mock.calls[0][1].email_to).toBe(user.email);
  });

  it('escapes client-controlled values (user-agent, IP)', async () => {
    vi.spyOn(KnownDevice, 'exists').mockResolvedValue(null);
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
    const r2 = req({}, 'x');
    r2.headers['x-forwarded-for'] = '<img src=x onerror=alert(1)>';
    await loginAlerts.sendLoginInitiatedAlert(user, r2, '');
    const data = post.mock.calls[0][1].data;
    expect(data.ipAddress).not.toContain('<');
    expect(data.ipAddress).toContain('&lt;img');
  });

  it('never throws when the email service is down', async () => {
    vi.spyOn(KnownDevice, 'exists').mockResolvedValue(null);
    vi.spyOn(axios, 'post').mockRejectedValue(new Error('ECONNREFUSED'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(loginAlerts.sendLoginInitiatedAlert(user, req({}), '')).resolves.toEqual({ sent: false });
  });

  it('device key: stable per device id, falls back to browser+OS, ignores malformed ids', () => {
    const info = loginAlerts.describeDevice(req({}));
    const a = loginAlerts.deviceKey('dev_abc123456', info);
    expect(loginAlerts.deviceKey('dev_abc123456', info)).toBe(a);
    expect(loginAlerts.deviceKey('dev_zzz999999', info)).not.toBe(a);
    expect(loginAlerts.deviceKey({ $ne: 1 }, info)).toBe(loginAlerts.deviceKey('', info));
    expect(a).toMatch(/^[a-f0-9]{64}$/);
  });
});

describe('suspended users', () => {
  const suspended = { _id: 'u1', email: 'sam@payflow.local', password: 'hash', status: false };

  it('sendOTPVerify: no OTP for a suspended user with the right password', async () => {
    vi.spyOn(Users, 'findOne').mockResolvedValue(suspended);
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    const post = vi.spyOn(axios, 'post');
    const res = mockRes();
    await base.sendmailOTPVerify(req({ email: suspended.email, password: 'Right#123' }), res);
    expect(res.body.status).toBe(false);
    expect(res.body.msg).toMatch(/suspended/i);
    expect(post).not.toHaveBeenCalled();
  });

  it('/auth/login: suspended user gets no session even with a valid OTP ticket', async () => {
    vi.spyOn(Users, 'findOne').mockResolvedValue(suspended);
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    const ticket = vi.spyOn(loginTicket, 'isLoginTicketValid').mockResolvedValue(true);
    const res = mockRes();
    await users.login(req({ email: suspended.email, password: 'Right#123', otpTicket: 'a'.repeat(64) }), res);
    expect(res.body.status).toBe(false);
    expect(res.body.msg).toMatch(/suspended/i);
    expect(ticket).not.toHaveBeenCalled();
  });
});

describe('deleted users', () => {
  // Status set back to true on a soft-deleted record must not let them in.
  const deleted = { _id: 'u2', email: 'del@payflow.local', password: 'hash', status: true, is_deleted: true };

  it('sendOTPVerify: no OTP for a deleted user, even with status true', async () => {
    vi.spyOn(Users, 'findOne').mockResolvedValue(deleted);
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    const post = vi.spyOn(axios, 'post');
    const res = mockRes();
    await base.sendmailOTPVerify(req({ email: deleted.email, password: 'Right#123' }), res);
    expect(res.body.status).toBe(false);
    expect(res.body.msg).toBe('Your account is not active. Please contact your administrator.');
    expect(post).not.toHaveBeenCalled();
  });

  it('/auth/login: deleted user gets no session even with a valid OTP ticket', async () => {
    vi.spyOn(Users, 'findOne').mockResolvedValue(deleted);
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true);
    const ticket = vi.spyOn(loginTicket, 'isLoginTicketValid').mockResolvedValue(true);
    const res = mockRes();
    await users.login(req({ email: deleted.email, password: 'Right#123', otpTicket: 'a'.repeat(64) }), res);
    expect(res.body.status).toBe(false);
    expect(res.body.msg).toMatch(/not active/i);
    expect(ticket).not.toHaveBeenCalled();
  });
});

describe('user management edits', () => {
  let umc, SessionService, modelPolicy;
  beforeAll(() => {
    umc = require('../controllers/user_management_conroller');
    SessionService = require('../services/sessionService');
    modelPolicy = require('../utils/modelPolicy');
  });

  const put = (id, body) => ({ params: { model: 'user_management', id }, body, user: { id: 'admin1' } });

  it('PUT update never writes credentials, tokens or lockout state', async () => {
    vi.spyOn(modelPolicy, 'assertModelWriteAccess').mockResolvedValue();
    vi.spyOn(Users, 'exists').mockResolvedValue(null);
    vi.spyOn(Users, 'findById').mockReturnValue({ lean: async () => ({ _id: 'u2', status: true }) });
    const upd = vi.spyOn(Users, 'findByIdAndUpdate').mockResolvedValue({ _id: 'u2', status: true });
    await umc.updateById(put('u2', {
      name: 'N', password: 'plain', token: 't', ref_token: 'r', locked: true,
      lockoutEnd: new Date(), passwordExpiration: new Date(2099, 0, 1),
    }), mockRes());
    expect(upd.mock.calls[0][1]).toEqual({ name: 'N' });
  });

  it('suspending a user revokes their sessions', async () => {
    vi.spyOn(modelPolicy, 'assertModelWriteAccess').mockResolvedValue();
    vi.spyOn(Users, 'exists').mockResolvedValue(null);
    vi.spyOn(Users, 'findById').mockReturnValue({ lean: async () => ({ _id: 'u2', status: true }) });
    vi.spyOn(Users, 'findByIdAndUpdate').mockResolvedValue({ _id: 'u2', status: false });
    const revoke = vi.spyOn(SessionService, 'revokeActiveSessions').mockResolvedValue({});
    await umc.updateById(put('u2', { status: false }), mockRes());
    expect(revoke).toHaveBeenCalledWith('u2', 'USER_SUSPENDED');
  });

  it('re-saving an already suspended user does not revoke again; activating never revokes', async () => {
    vi.spyOn(modelPolicy, 'assertModelWriteAccess').mockResolvedValue();
    vi.spyOn(Users, 'exists').mockResolvedValue(null);
    const revoke = vi.spyOn(SessionService, 'revokeActiveSessions').mockResolvedValue({});
    vi.spyOn(Users, 'findById').mockReturnValue({ lean: async () => ({ _id: 'u2', status: false }) });
    vi.spyOn(Users, 'findByIdAndUpdate').mockResolvedValue({ _id: 'u2', status: false });
    await umc.updateById(put('u2', { status: false }), mockRes());
    Users.findByIdAndUpdate.mockResolvedValue({ _id: 'u2', status: true });
    await umc.updateById(put('u2', { status: true }), mockRes());
    expect(revoke).not.toHaveBeenCalled();
  });

  it('edit cannot take another user\'s email', async () => {
    vi.spyOn(modelPolicy, 'assertModelWriteAccess').mockResolvedValue();
    vi.spyOn(Users, 'exists').mockResolvedValue({ _id: 'other' });
    const upd = vi.spyOn(Users, 'findByIdAndUpdate');
    const res = mockRes();
    await umc.updateById(put('u2', { email: 'taken@payflow.local' }), res);
    expect(res.body).toEqual({ status: false, message: 'Email already exists' });
    expect(upd).not.toHaveBeenCalled();
  });
});
