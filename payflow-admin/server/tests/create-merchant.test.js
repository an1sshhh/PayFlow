/**
 * POST /api/auth/merchant/new/registration creates the merchant at once: there
 * is no separate registration and approval step.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const axios = require('axios');
const Merchant = require('../models/merchant');
const MerchantLogin = require('../models/merchant_login');
const Registration = require('../models/merchant_registration');
const ResetPassword = require('../models/merchant_reset_password');
const AdminLogs = require('../models/adminLogs');
const controller = require('../controllers/merchant_controller');

const form = () => ({
  name: 'Asha Rao', isd_code: '91', phone_number: '9876543210', email_id: 'shop@example.com',
  company_name: 'Test Shop', website: 'https://shop.example.com', address: '12 Example Street',
  city: 'Mumbai', state: 'Maharashtra', country: 'India', area_code: '400001',
  business_type: 'registered', business_category: 'GENERAL', monthly_transactions: '0-1', employees: '1-19',
  bank_acc_number: '1234567890', pan_card: 'ABCDE1234F', status: 'draft',
});

function fakeRes() {
  const res = { statusCode: 200 };
  res.status = vi.fn((c) => { res.statusCode = c; return res; });
  res.send = vi.fn((b) => { res.body = b; return res; });
  return res;
}

let saved;
let deleted;
beforeEach(() => {
  saved = {};
  deleted = [];
  for (const [name, Model] of Object.entries({ merchant: Merchant, login: MerchantLogin, registration: Registration })) {
    vi.spyOn(Model.prototype, 'save').mockImplementation(async function () { saved[name] = this; return this; });
    vi.spyOn(Model.prototype, 'deleteOne').mockImplementation(async () => { deleted.push(name); });
  }
  for (const m of ['cards', 'banks', 'wallets']) vi.spyOn(require(`../models/${m}`), 'find').mockResolvedValue([]);
  vi.spyOn(MerchantLogin, 'findOne').mockResolvedValue(null);
  vi.spyOn(ResetPassword, 'findOneAndUpdate').mockResolvedValue({});
  vi.spyOn(AdminLogs, 'addLogs').mockResolvedValue({});
  vi.spyOn(axios, 'head').mockResolvedValue({ status: 200 });
  vi.spyOn(axios, 'post').mockResolvedValue({ data: { status: true } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const run = async (body) => {
  const res = fakeRes();
  await controller.createMerchant({ body, user: { id: 'u1', first_name: 'Admin' }, headers: {} }, res);
  return res;
};

describe('createMerchant', () => {
  it('creates an active merchant with a MID and password, and its login', async () => {
    const res = await run(form());
    expect(res.body).toMatchObject({ status: true, email_sent: true });
    expect(String(res.body.id)).toBe(String(saved.merchant._id));
    expect(saved.merchant).toMatchObject({ name: 'Test Shop', email: 'shop@example.com', status: 'A', contact: '9876543210' });
    expect(saved.merchant.mid).toHaveLength(20);
    expect(saved.merchant.password).toHaveLength(25);
    expect(saved.login.rid.map(String)).toEqual([String(saved.merchant._id)]);
  });

  it('keeps the bank and PAN details, with the PAN encrypted and the status set by the server', async () => {
    await run(form());
    expect(saved.registration).toMatchObject({ status: 'A', final_status: 'APPROVED', bank_acc_number: '1234567890' });
    expect(saved.registration.pan_card).toBeTruthy();
    expect(saved.registration.pan_card).not.toContain('ABCDE1234F');
  });

  it('refuses an email that already has a login', async () => {
    MerchantLogin.findOne.mockResolvedValue({ _id: 'x' });
    const res = await run(form());
    expect(res.body).toEqual({ status: false, message: 'Email already exists' });
    expect(saved).toEqual({});
  });

  it('saves nothing when a required field is missing, and names it', async () => {
    const res = await run({ ...form(), employees: '' });
    expect(res.body.status).toBe(false);
    expect(res.body.message).toContain('employees');
    expect(saved).toEqual({});
  });

  it('undoes the merchant when a later save fails', async () => {
    MerchantLogin.prototype.save.mockRejectedValue(new Error('db down'));
    const res = await run(form());
    expect(res.statusCode).toBe(500);
    expect(deleted).toEqual(['merchant']);
  });

  it('still creates the merchant when the credentials email fails, and says so', async () => {
    axios.post.mockRejectedValue(new Error('refused'));
    const res = await run(form());
    expect(res.body).toMatchObject({ status: true, email_sent: false });
    expect(deleted).toEqual([]);
  });

  it('needs Edit on Merchant List', () => {
    const routes = fs.readFileSync(path.join(__dirname, '..', 'routes', 'auth.js'), 'utf8');
    expect(routes).toMatch(/new\/registration', verifyToken, requireEditAccess\('Merchant List'\)/);
  });
});
