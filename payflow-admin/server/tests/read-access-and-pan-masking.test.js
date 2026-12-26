/**
 * Role-based reads on generic endpoints + PAN masking
 *
 * 1. Generic reads of sensitive collections need a page permission that uses
 *    them; reference collections stay readable; superusers read everything.
 * 2. Merchant secrets / terminal API keys are stripped for users without
 *    "Merchant List", on generic reads and on merchant.js routes.
 * 3. Restricted card numbers are returned masked (first 6 + last 4).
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
let base;

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  globalThis.generateOrderReports = () => {};
  roleAccess = require('../middleware/roleAccessCheck');
  guard = require('../middleware/genericReadGuard');
  base = require('../controllers/base.controller');
});

afterEach(() => vi.restoreAllMocks());

function fakeRes() {
  const res = { statusCode: 200, body: undefined, sent: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (b) => { res.sent = b; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}

/** User whose role grants exactly `labels` (superuser if labels === 'admin'). */
function grant(labels) {
  vi.spyOn(roleAccess, 'hasMenuAccess').mockImplementation(async (_id, label) =>
    labels === 'admin' ? true : labels.includes(label));
}

async function runGuard(model, labels) {
  grant(labels);
  const res = fakeRes();
  const next = vi.fn();
  await guard({ body: { model }, params: {}, user: { id: 'u1' } }, res, next);
  return { res, next };
}

describe('generic read permission', () => {
  it.each([
    ['user_management', []],
    ['order_model', ['Settlements']],
    ['customer_card', ['Transactions']],
    ['smtp_config', ['Merchant List']],
    ['restrictcard', ['Transactions']],
    ['integration_config', ['Merchant List', 'User Management']],
  ])('denies %s to a user without a matching page', async (model, labels) => {
    const { res, next } = await runGuard(model, labels);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it.each([
    ['user_management', ['Tickets']],
    ['order_model', ['Transactions']],
    ['restrictcard', ['Blocklists']],
    ['currencies', []],          // reference data
    ['status_codes', []],
    ['integration_config', 'admin'],
  ])('allows %s with %j', async (model, labels) => {
    const { next } = await runGuard(model, labels);
    expect(next).toHaveBeenCalled();
  });
});

const merchantDoc = {
  name: 'Acme', mid: 'M1',
  password: 'p', hash_secret: 'h', aes_salt: 's', client_private_rsa: 'k',
  WEBHOOK_SECRET: 'w', payout_rsa_private_key: 'k2',
  sftp: { host: 'x', password: 'sp' },
  services: { creditcards: { tdr: 1 } },
};

describe('merchant secret redaction', () => {
  it('generic read strips secrets for users without Merchant List', async () => {
    const { res, next } = await runGuard('merchant', ['Transactions']);
    expect(next).toHaveBeenCalled();
    res.send({ items: [merchantDoc] });
    const m = res.sent.items[0];
    expect(m).toMatchObject({ name: 'Acme', mid: 'M1', services: { creditcards: { tdr: 1 } }, sftp: { host: 'x' } });
    for (const k of ['password', 'hash_secret', 'aes_salt', 'client_private_rsa', 'WEBHOOK_SECRET', 'payout_rsa_private_key']) {
      expect(m[k]).toBeUndefined();
    }
    expect(m.sftp.password).toBeUndefined();
  });

  it('keeps everything for Merchant List users', async () => {
    const { res } = await runGuard('merchant', ['Merchant List']);
    res.send({ items: [merchantDoc] });
    expect(res.sent.items[0].hash_secret).toBe('h');
  });

  it('merchant.js routes strip secrets and terminal api keys', async () => {
    grant(['Transactions']);
    const res = fakeRes();
    const next = vi.fn();
    await guard.merchantSecretRedactor({ user: { id: 'u1' } }, res, next);
    res.send({ data: { ...merchantDoc, terminals: [{ name: 'T1', api_key: 'live' }] } });
    expect(res.sent.data.hash_secret).toBeUndefined();
    expect(res.sent.data.terminals[0]).toEqual({ name: 'T1' });
  });

  it('every merchant.js GET that decrypts a request uses the redactor', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'merchant.js'), 'utf8');
    const gets = src.split('\n').filter((l) => l.startsWith('router.get(') && l.includes('verifyToken') && l.includes('reqDecrypt') && !l.includes('requireAccess'));
    expect(gets.length).toBeGreaterThan(20);
    for (const l of gets) expect(l).toContain('merchantSecretRedactor');
  });
});

describe('PAN masking', () => {
  it.each([
    ['4111111111111111', '411111******1111'],
    ['378282246310005', '378282*****0005'],
    ['1234', '1234'],
    ['', ''],
  ])('%s → %s', (pan, masked) => {
    expect(base._maskPan(pan)).toBe(masked);
  });

  it('findById on restrictcard never returns the full number', async () => {
    const keystore = require('../services/keystore');
    const Restrict = require('../models/restrictcard');
    vi.spyOn(keystore, 'decryptCreditCardNumber').mockResolvedValue('4111111111111111');
    vi.spyOn(keystore, 'decrypt').mockReturnValue('k');
    vi.spyOn(Restrict, 'findById').mockResolvedValue({ _id: 'r1', value: 'cipher' });
    const res = fakeRes();
    await base.findById({ body: { model: 'restrictcard', id: 'r1' }, user: { id: 'u1' } }, res);
    const out = res.sent ?? res.body;
    expect(JSON.stringify(out)).not.toContain('4111111111111111');
    expect(JSON.stringify(out)).toContain('411111******1111');
  });
});
