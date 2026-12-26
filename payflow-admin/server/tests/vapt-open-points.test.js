/**
 * VAPT open points: 4.9 weak password policy, 4.1 SVG upload via site config,
 * 4.6 strict CSP (print windows must not use inline scripts).
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';

vi.mock('../models/merchant_bin_config', () => {
  function M() {}
  M.syncIndexes = vi.fn().mockResolvedValue({});
  return M;
});
vi.mock('../controllers/funnel_report_scheduler.controller', () => ({ refreshFunnelSchedules: vi.fn().mockResolvedValue({}) }));
vi.mock('../services/payout_reports', () => ({ generateOrderReports: vi.fn().mockResolvedValue(null) }));

let validatePassword, site, SiteConfig, base, MerchantLogin, Users, roleAccess;
beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  globalThis.generateOrderReports = () => {};
  ({ validatePassword } = require('../utils/passwordPolicy'));
  site = require('../controllers/site_config');
  SiteConfig = require('../models/site_config');
  roleAccess = require('../middleware/roleAccessCheck');
  Users = require('../models/user_management');
  base = require('../controllers/base.controller');
  MerchantLogin = require('../models/merchant_login');
});
afterEach(() => vi.restoreAllMocks());

function fakeRes() {
  const res = { headers: null, body: null, code: 200 };
  res.send = vi.fn((b) => { res.body = b; return res; });
  res.json = res.send;
  res.status = (c) => { res.code = c; return res; };
  res.error = vi.fn((message, code) => { res.code = code; res.body = { status: false, message }; return res; });
  res.success = vi.fn((data) => { res.body = { status: true, data }; return res; });
  res.writeHead = (c, h) => { res.code = c; res.headers = h; };
  res.end = vi.fn();
  return res;
}

describe('password policy', () => {
  it.each([
    'Test@1234567', 'PayFlow@2026', 'PayFlow@202620', 'P4yflow@2026', 'Summer@20262', 'December@2026', 'Welcome@2026',
    'P@ssw0rd#9471', 'Admin@1234567', 'Sunshine@2026', 'Football@2026', 'Short@1a', '', undefined, 123456789012,
    'Changeme@2026', 'Cricket@20262', 'Payment@20262', 'Ch4ngeme#2026', 'Cr1cket@20262', '2026@Bangalore', 'Qazwsx@123edc',
    { length: 20 }, 'Aa1@'.repeat(30), 'Lantern&Orbit42'.repeat(4),
  ])('rejects %s', (pw) => expect(validatePassword(pw).valid).toBe(false));

  it.each(['PayFlow#Blue-Harbour-2026', 'kT7#vQ9!mZ2@', 'Lantern&Orbit42', 'RiverQuartz$81', 'River!Stone#48', 'Compass#Lattice7'])(
    'accepts %s', (pw) => expect(validatePassword(pw)).toEqual({ valid: true }));

  it('rejects the account name and email, but not the shared email domain', () => {
    expect(validatePassword('Ranveer#Orbit42', ['Ranveer Kohli']).valid).toBe(false);
    expect(validatePassword('Kohlis#Orbit42x', ['r.kohlis@example.com']).valid).toBe(false);
    expect(validatePassword('Lantern&Orbit42', ['Ranveer Kohli', 'r.kohlis@lantern.com']).valid).toBe(true);
  });
});

describe('client copy of the pattern rules', () => {
  it('uses the same word lists and patterns as the server', () => {
    const read = (f) => fs.readFileSync(path.resolve(__dirname, '../..', f), 'utf8');
    const server = read('server/utils/passwordPolicy.js');
    const client = read('src/app/shared/utils/password-policy.ts');
    for (const name of ['DISALLOWED_PATTERNS', 'PREDICTABLE_WORDS', 'SEQUENCE_RE']) {
      const pick = (src) => src.match(new RegExp(`const ${name} = ([^;]+);`))[1].replace(/\s+/g, '');
      expect(pick(client)).toBe(pick(server));
    }
  });
});

describe('merchant and admin user writes', () => {
  const user = { name: 'Asha', last_name: 'Rao', email: 'a@example.com', password: 'PayFlow@2026' };
  // Superuser, so the model write policy passes and only the password check can refuse.
  const asSuperuser = () => vi.spyOn(Users, 'findById').mockReturnValue(
    { lean: async () => ({ _id: 'u1', role: 'admin', status: true }), select: () => ({ lean: async () => ({ _id: 'u1', role: 'admin', status: true }) }) });

  it('/base/usercreate refuses a weak password before any lookup', async () => {
    asSuperuser();
    const find = vi.spyOn(MerchantLogin, 'findOne');
    const res = fakeRes();
    await base.usercreate({ user: { id: 'u1' }, body: { model: 'merchant_login', data: { ...user } } }, res);
    expect(res.body.message).toMatch(/single word/);
    expect(find).not.toHaveBeenCalled();
  });

  it.each(['user_management', 'merchant_login'])('/base/create cannot set a %s password', async (model) => {
    asSuperuser();
    const res = fakeRes();
    await base.create({ user: { id: 'u1' }, body: { model, data: { ...user } } }, res);
    expect(res.code).toBe(400);
    expect(res.body.message).toMatch(/Password cannot be set/);
  });
});

describe('/site/config images', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const save = async (file) => {
    vi.spyOn(SiteConfig, 'findOne').mockResolvedValue({ _id: 's1' });
    const update = vi.spyOn(SiteConfig, 'updateOne').mockResolvedValue({});
    const res = fakeRes();
    await site.save_config({ body: { name: 'PayFlow', desc: 'd' }, files: { logo: file } }, res);
    return { res, update };
  };

  it.each([['logo.svg', 'image/svg+xml'], ['logo.png', 'image/png']])('rejects SVG content sent as %s', async (name, mimetype) => {
    const { res, update } = await save({ name, mimetype, data: SVG });
    expect(res.code).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });

  it('stores a PNG with the type taken from its bytes', async () => {
    const { update } = await save({ name: 'x.png', mimetype: 'text/html', data: PNG });
    expect(update.mock.calls[0][1].$set.logo.contentType).toBe('image/png');
  });

  it.each([['image/svg+xml', 'image/svg+xml'], ['text/html', 'application/octet-stream']])(
    'serves an already stored %s sandboxed', async (stored, served) => {
      vi.spyOn(SiteConfig, 'findOne').mockResolvedValue({ logo: { data: SVG, contentType: stored } });
      const res = fakeRes();
      await site.readLogoimage({}, res);
      expect(res.headers['Content-Type']).toBe(served);
      expect(res.headers['Content-Security-Policy']).toContain('sandbox');
    });
});

describe('strict CSP', () => {
  const root = path.resolve(__dirname, '../..');
  it('has no unsafe script source', () => {
    const app = fs.readFileSync(path.join(root, 'server/app.js'), 'utf8');
    expect(app).toMatch(/"script-src": \["'self'"\]/);
    expect(app).toMatch(/"script-src-attr": \["'none'"\]/);
  });
  it.each([
    ['src/app/reports/eod-report/eod-report.component.ts', 'eod-report-print.js'],
    ['src/app/reports-server/reports/enbd-eod/enbd-eod.component.ts', 'enbd-eod-print.js'],
    ['src/index.html', 'theme-init.js'],
  ])('%s loads its script from a file', (file, script) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    expect(text).not.toMatch(/<script>/);
    expect(text).toContain(`/${script}"></script>`);
    expect(fs.existsSync(path.join(root, 'public', script))).toBe(true);
  });
});
