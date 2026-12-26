/**
 * Security recheck fixes
 *
 * 1. Credential / session collections can't be loaded by request-supplied name.
 * 2. Generic writes to user / role / menu / SMTP collections need the matching
 *    menu permission (superusers pass); generic updates can't set password/tokens.
 * 3. User documents never serialise password / token / ref_token.
 * 4. /api/assets/image can't escape uploads/; /api/upload needs login and images.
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

let modelLoader;
let policy;
let roleAccess;
let Users;
let MerchantLogin;
let base;

beforeAll(() => {
  process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
  vi.resetModules();
  globalThis.generateOrderReports = () => {};
  modelLoader = require('../utils/modelLoader');
  policy = require('../utils/modelPolicy');
  roleAccess = require('../middleware/roleAccessCheck');
  Users = require('../models/user_management');
  MerchantLogin = require('../models/merchant_login');
  base = require('../controllers/base.controller');
});

afterEach(() => vi.restoreAllMocks());

function fakeRes() {
  const res = { statusCode: 200, body: undefined };
  res.status = (c) => { res.statusCode = c; return res; };
  res.send = (b) => { res.body = b; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.error = (b) => { res.body = b; return res; };
  return res;
}

describe('secret collections', () => {
  it.each(['user_session', 'otp_store', 'golden_otp', 'passwordHistory', 'merchantPasswordHistory', 'user_reset_password', 'merchant_reset_password'])(
    '%s cannot be loaded by name', (name) => {
      expect(() => modelLoader.loadModel(name)).toThrow(/not allowed/);
    });
});

describe('generic write permission', () => {
  it('blocks a user without the menu permission from writing user_management', async () => {
    vi.spyOn(roleAccess, 'hasMenuAccess').mockResolvedValue(false);
    await expect(policy.assertModelWriteAccess({ user: { id: 'u1' } }, 'user_management')).rejects.toMatchObject({ status: 403 });
  });

  it('allows it with the permission, and ignores non-protected models', async () => {
    const has = vi.spyOn(roleAccess, 'hasMenuAccess').mockResolvedValue(true);
    await expect(policy.assertModelWriteAccess({ user: { id: 'u1' } }, 'role')).resolves.toBeUndefined();
    expect(has).toHaveBeenCalledWith('u1', 'Role Management');
    has.mockClear();
    await expect(policy.assertModelWriteAccess({ user: { id: 'u1' } }, 'banks')).resolves.toBeUndefined();
    expect(has).not.toHaveBeenCalled();
  });

  it('permission_master accepts Routing Pages access (not only Admin Menu)', async () => {
    const has = vi.spyOn(roleAccess, 'hasMenuAccess').mockImplementation(async (_u, label) => label === 'Routing Pages');
    await expect(policy.assertModelWriteAccess({ user: { id: 'u1' } }, 'permission_master')).resolves.toBeUndefined();
    has.mockResolvedValue(false);
    await expect(policy.assertModelWriteAccess({ user: { id: 'u1' } }, 'permission_master')).rejects.toMatchObject({ status: 403 });
  });

  it('base updateById refuses a role change without permission', async () => {
    vi.spyOn(roleAccess, 'hasMenuAccess').mockResolvedValue(false);
    const upd = vi.spyOn(Users, 'findByIdAndUpdate');
    const res = fakeRes();
    await base.updateById({ params: { model: 'user_management', id: '64b7f0c2a1b2c3d4e5f60718' }, body: { role: 'admin' }, user: { id: 'u1' } }, res);
    expect(res.statusCode).toBe(403);
    expect(upd).not.toHaveBeenCalled();
  });

  it('base updateById never writes password or tokens on user models', async () => {
    vi.spyOn(roleAccess, 'hasMenuAccess').mockResolvedValue(true);
    vi.spyOn(Users, 'findById').mockReturnValue({ lean: async () => ({ _id: 'x' }) });
    const upd = vi.spyOn(Users, 'findByIdAndUpdate').mockResolvedValue({ _id: 'x' });
    const res = fakeRes();
    await base.updateById({ params: { model: 'user_management', id: '64b7f0c2a1b2c3d4e5f60718' }, body: { name: 'n', password: 'p', token: 't', ref_token: 'r' }, user: { id: 'u1' }, headers: {} }, res);
    expect(upd.mock.calls[0][1]).toEqual({ name: 'n' });
  });
});

describe('serialisation', () => {
  it.each([
    ['user_management', () => new Users({ name: 'a', email: 'a@b.c', password: 'hash', token: 't', ref_token: 'r' })],
    ['merchant_login', () => new MerchantLogin({ name: 'a', email: 'a@b.c', password: 'hash', token: 't', ref_token: 'r' })],
  ])('%s JSON has no password / token / ref_token', (_n, make) => {
    const doc = make();
    const json = JSON.parse(JSON.stringify(doc));
    expect(json.password).toBeUndefined();
    expect(json.token).toBeUndefined();
    expect(json.ref_token).toBeUndefined();
    expect(doc.password).toBe('hash'); // server code still sees it
  });
});

describe('app.js file routes', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  it('assets/image resolves names inside uploads/ only', () => {
    const block = src.slice(src.indexOf("app.get('/api/assets/image/:name'"), src.indexOf("app.get('/demo'"));
    expect(block).toContain('resolveInside');
    expect(block).not.toContain('filePath + imageName');
  });
  it('upload requires login and maps image MIME types to fixed extensions', () => {
    expect(src).toMatch(/app\.post\('\/api\/upload', require\('\.\/middleware\/auth'\)/);
    expect(src).not.toMatch(/mimetype\.split\("\/"\)\[1\]/);
  });
});
