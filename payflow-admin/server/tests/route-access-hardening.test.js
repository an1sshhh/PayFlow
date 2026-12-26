/**
 * Route access hardening
 *
 * 1. Admin-only routes that served data, files or documents without login now
 *    carry verifyToken; branding images and the gateway return page stay public.
 * 2. File download routes can't escape their folder.
 * 3. Image preview only serves the payment-method / business-type collections.
 * 4. The public payment-confirmation endpoint masks customer contact details.
 * 5. verifyToken no longer skips /settlement/generate/report/.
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

let base;
let merchantController;
let safePath;
let OrderModel;

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  globalThis.generateOrderReports = () => {};
  safePath = require('../utils/safePath');
  OrderModel = require('../models/order_model');
  base = require('../controllers/base.controller');
  merchantController = require('../controllers/merchant_controller');
});

afterEach(() => vi.restoreAllMocks());

/** Map "METHOD path" → middleware/handler source text, read from the routes file. */
function routeTable(file) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'routes', file), 'utf8');
  const table = {};
  const re = /router\.(get|post|put|delete|patch)\(\s*['"]([^'"]+)['"]\s*,([^;]*)\);/g;
  let m;
  while ((m = re.exec(src))) table[`${m[1].toUpperCase()} ${m[2]}`] = m[3];
  return table;
}

describe('login required', () => {
  const base_ = routeTable('base_routes.js');
  const merchant = routeTable('merchant.js');

  it.each([
    'GET /site/config/info', 'GET /get/image/preview/:model/:name/:id', 'GET /get/file/:name',
    'GET /get/pdfreport/:name', 'GET /order-transaction-report/download/:name',
    'GET /settlement/generate/report/:id', 'GET /reconcilation/sample-file', 'GET /recon/generate/:id',
    'GET /pandlreports', 'GET /get/subFile/:name', 'GET /timezones', 'GET /get/countries/data',
    'POST /get/states/:data',
  ])('base %s has verifyToken', (route) => {
    expect(base_[route]).toBeDefined();
    expect(base_[route]).toContain('verifyToken');
  });

  it.each([
    'GET /key/document/:id/:code', 'GET /test/booking/:id', 'GET /test/confirmation/:id',
    'GET /merchant_onboard/byid', 'GET /merchant_onboard/byid/:id', 'POST /merchant/documents_by_type',
    'GET /assets/image/new_merchant/:id', 'GET /assets/image/merchant/document/:regid/:docid',
    'GET /merchant_approved/byid', 'GET /merchant_approved/byid/:id',
  ])('merchant %s has verifyToken', (route) => {
    expect(merchant[route]).toBeDefined();
    expect(merchant[route]).toContain('verifyToken');
  });

  it('the unauthenticated migration route is gone', () => {
    expect(base_['GET /migration-script']).toBeUndefined();
  });

  it.each([
    ['base_routes.js', 'GET /site/image/logo'],
    ['base_routes.js', 'GET /site/image/fevicon.png'],
    ['merchant.js', 'GET /callback/confirmation/:id'],
  ])('%s %s stays public (used before login / by the gateway)', (file, route) => {
    const t = routeTable(file);
    expect(t[route]).toBeDefined();
    expect(t[route]).not.toContain('verifyToken');
  });
});

describe('verifyToken skip list', () => {
  it('no longer skips settlement report generation', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'middleware', 'auth.js'), 'utf8');
    const line = src.split('\n').find((l) => l.includes('const exceptionPath'));
    expect(line).not.toContain('settlement');
  });
});

describe('safePath.resolveInside', () => {
  const dir = '/srv/uploads';
  it.each(['report.csv', 'order_txn_2026.csv', 'Funnel_Report_Acme & Co.pdf'])('accepts %s', (n) => {
    expect(safePath.resolveInside(dir, n)).toBe(path.join(dir, n));
  });
  it.each(['../.env', '..', 'a/../../etc/passwd', 'a\\..\\x', '.env', '', 'x\0y', null, 'ok..csv'])('rejects %s', (n) => {
    expect(safePath.resolveInside(dir, n)).toBeNull();
  });
});

function fakeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.writeHead = vi.fn();
  res.end = vi.fn();
  return res;
}

describe('file download handlers', () => {
  it.each(['showFile', 'showSubscriptionFile'])('%s refuses traversal without touching the disk', async (handler) => {
    const read = vi.spyOn(fs, 'readFileSync');
    const res = fakeRes();
    await base[handler]({ params: { name: '../../server/.env' } }, res);
    expect(res.statusCode).toBe(400);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('image preview', () => {
  it('refuses collections outside the allow-list', async () => {
    const res = fakeRes();
    await base.readimageFromDB({ params: { model: 'user_management', name: 'password', id: '64b7f0c2a1b2c3d4e5f60718' } }, res);
    expect(res.statusCode).toBe(400);
  });

  it('refuses a bad field name or id', async () => {
    let res = fakeRes();
    await base.readimageFromDB({ params: { model: 'banks', name: 'image.data', id: '64b7f0c2a1b2c3d4e5f60718' } }, res);
    expect(res.statusCode).toBe(400);
    res = fakeRes();
    await base.readimageFromDB({ params: { model: 'banks', name: 'image', id: 'nope' } }, res);
    expect(res.statusCode).toBe(400);
  });
});

describe('payment confirmation (public)', () => {
  it('masks customer mobile and email', async () => {
    vi.spyOn(OrderModel, 'findOne').mockResolvedValue({
      status: 'CAPTURED', amount: 1000, customer_first_name: 'Asha', customer_last_name: 'K',
      customer_mobile: '9876543210', customer_email: 'asha.k@example.com',
      trans_id: 't1', merchant_order_token: 'tok', acquirer_name: 'acq'
    });
    const res = fakeRes();
    await merchantController.confirmation({ params: { id: 'tok' } }, res);
    expect(res.body.data.customer_mobile).toBe('******3210');
    expect(res.body.data.customer_email).toBe('a*****@example.com');
    expect(res.body.data.status).toBe('CAPTURED');
  });
});
