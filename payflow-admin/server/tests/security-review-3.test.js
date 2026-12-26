/**
 * Third security review
 *
 * 1. Every route that writes to a request-named collection applies the write
 *    policy (modelWriteGuard), not only /base/create|update|delete.
 * 2. Client filters can't use JS-executing operators ($where, $function,
 *    $accumulator) or oversized regex strings.
 * 3. Login / sendOTPVerify reject non-string email/password (operator injection).
 * 4. The email service requires the shared INTERNAL_API_TOKEN, and the API
 *    server sends it on every call to the email service.
 */

import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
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

let guard;
let roleAccess;
let users;
let base;
let Users;

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  globalThis.generateOrderReports = () => {};
  roleAccess = require('../middleware/roleAccessCheck');
  guard = require('../middleware/genericReadGuard');
  Users = require('../models/user_management');
  users = require('../controllers/users');
  base = require('../controllers/base.controller');
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.INTERNAL_API_TOKEN;
});

function fakeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

describe('modelWriteGuard', () => {
  it('blocks writes to protected collections without permission', async () => {
    vi.spyOn(roleAccess, 'hasMenuAccess').mockResolvedValue(false);
    const res = fakeRes();
    const next = vi.fn();
    await guard.modelWriteGuard({ params: {}, body: { model: 'user_management' }, user: { id: 'u1' } }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('blocks secret collections outright and lets ordinary ones through', async () => {
    vi.spyOn(roleAccess, 'hasMenuAccess').mockResolvedValue(true);
    let res = fakeRes();
    let next = vi.fn();
    await guard.modelWriteGuard({ params: { model: 'user_session' }, body: {}, user: { id: 'u1' } }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);

    res = fakeRes();
    next = vi.fn();
    await guard.modelWriteGuard({ params: {}, body: { model: 'banks' }, user: { id: 'u1' } }, res, next);
    expect(next).toHaveBeenCalled();
  });

  it('is mounted on every request-named write route', () => {
    const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'routes', f), 'utf8');
    const base_ = read('base_routes.js');
    for (const r of ["'/createProration/:model'", "'/createScheduler'", '"/transactionUpdate"', "'/createDocument/:model'",
      "'/uploadmultiplerule/:model'", '"/chargebackUpdate"', "'/createworkflow'", "'/uniqueInsert'",
      "'/payouts_ledger/create'", "'/payouts_contacts/create'"]) {
      const line = base_.split('\n').find((l) => l.includes(r));
      expect(line, r).toContain('modelWriteGuard');
    }
    expect(read('fraud-prevention.js')).toMatch(/'\/add',.*modelWriteGuard/);
    expect(read('fraud-prevention.js')).toMatch(/'\/delete',.*modelWriteGuard/);
    expect(read('merchant.js')).toMatch(/updateAcquirers".*modelWriteGuard/);
    expect(read('merchant.js')).toMatch(/updateCurrencies".*modelWriteGuard/);
  });
});

describe('rejectDangerousFilters', () => {
  const run = (body) => {
    const res = fakeRes();
    const next = vi.fn();
    guard.rejectDangerousFilters({ body }, res, next);
    return { res, next };
  };

  it.each([
    [{ model: 'banks', filters: { $where: 'sleep(5000)' } }],
    [{ model: 'banks', filters: { name: { $function: { body: 'x', args: [], lang: 'js' } } } }],
    [{ model: 'banks', filters: { a: [{ $accumulator: {} }] } }],
  ])('rejects %j', (body) => {
    const { res, next } = run(body);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
  });

  it('rejects oversized regex search strings', () => {
    const { res } = run({ filters: { name: '/' + 'a'.repeat(300) + '/' } });
    expect(res.statusCode).toBe(400);
  });

  it('allows normal filters, including ordinary operators', () => {
    const { next } = run({ model: 'order_model', filters: { status: 'CAPTURED', name: '/acme/', createdAt: { $gte: '2026-10-01' } } });
    expect(next).toHaveBeenCalled();
  });
});

describe('operator injection at login', () => {
  it('/auth/login rejects an object email without querying', async () => {
    const find = vi.spyOn(Users, 'findOne');
    const res = fakeRes();
    await users.login({ body: { email: { $ne: null }, password: 'x' }, headers: {} }, res);
    expect(res.body.status).toBe(false);
    expect(find).not.toHaveBeenCalled();
  });

  it('/sendOTPVerify rejects an object email without querying', async () => {
    const find = vi.spyOn(Users, 'findOne');
    const res = fakeRes();
    await base.sendmailOTPVerify({ body: { email: { $gt: '' }, password: 'x' }, headers: {} }, res);
    expect(res.body.status).toBe(false);
    expect(find).not.toHaveBeenCalled();
  });
});

describe('email service internal token', () => {
  const mw = require('../../email_service/middleware/internalToken');
  const run = (headers) => {
    const res = fakeRes();
    const next = vi.fn();
    mw({ headers }, res, next);
    return { res, next };
  };

  it('rejects calls without the right token once configured', () => {
    process.env.INTERNAL_API_TOKEN = 'shared-secret';
    expect(run({}).res.statusCode).toBe(401);
    expect(run({ 'x-internal-token': 'wrong' }).res.statusCode).toBe(401);
    expect(run({ 'x-internal-token': 'shared-secret' }).next).toHaveBeenCalled();
  });

  it('still works (with a warning) while the token is not configured', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(run({}).next).toHaveBeenCalled();
    write.mockRestore();
  });

  it('API server attaches the token to email-service calls only', async () => {
    const config = require('../config');
    const axios = require('axios');
    const prev = { loc: config.email_location, tok: config.internal_api_token };
    config.email_location = 'http://email.internal:3002';
    config.internal_api_token = 'shared-secret';
    require('../utils/emailServiceAuth').installEmailServiceAuth();
    const handlers = axios.interceptors.request.handlers.filter(Boolean);
    const apply = async (url) => {
      let cfg = { url, headers: {} };
      for (const h of handlers) cfg = await h.fulfilled(cfg);
      return cfg.headers['x-internal-token'];
    };
    expect(await apply('http://email.internal:3002/api/sendmail')).toBe('shared-secret');
    expect(await apply('https://api.example.com/pay')).toBeUndefined();
    config.email_location = prev.loc;
    config.internal_api_token = prev.tok;
  });
});
