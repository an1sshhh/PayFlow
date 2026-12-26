/**
 * User Preferences — theme/appearance persistence
 *
 * Validates the user_management controller's get/save preference endpoints:
 *
 * 1. getUserPreferences returns the default theme when no row exists
 * 2. getUserPreferences returns the stored identifiers
 * 3. saveUserPreferences upserts only whitelisted identifier/enum fields
 *    (never raw colors or full configs)
 * 4. saveUserPreferences rejects invalid enum values with 400
 * 5. saveUserPreferences rejects a request with no valid fields
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const USER_ID = '507f1f77bcf86cd799439011';

// The controller does `require("../models/user_preferences")` at the top level.
// `require()` returns the same cached exports object every time, so spying on
// that object's statics BEFORE the controller module is loaded guarantees the
// controller sees the spy (same pattern as activity-audit-bulk-payout.test.js).
let UserPreferences;

beforeEach(async () => {
  vi.resetModules();
  UserPreferences = require('../models/user_preferences');
  controller = require('../controllers/user_management_conroller');
});

let controller;

afterEach(() => {
  vi.restoreAllMocks();
});

function mockReq(body = {}, user = { id: USER_ID }) {
  return { body, user };
}

function mockRes() {
  const res = {
    status: vi.fn(function () {
      return this;
    }),
    send: vi.fn(function () {
      return this;
    }),
  };
  return res;
}

function mockFindOne(result) {
  return vi.spyOn(UserPreferences, 'findOne').mockReturnValue({
    lean: vi.fn().mockResolvedValue(result),
  });
}

describe('getUserPreferences()', () => {
  it('returns the default theme when no preference row exists', async () => {
    mockFindOne(null);
    const req = mockReq();
    const res = mockRes();

    await controller.getUserPreferences(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith({
      status: true,
      data: {
        theme_mode: 'light',
        dark_variant: 'slate',
        accent_color: 'blue',
        custom_color_id: null,
      },
    });
  });

  it('returns the stored identifiers when a row exists', async () => {
    mockFindOne({
      theme_mode: 'dark',
      dark_variant: 'oled',
      accent_color: 'teal',
      custom_color_id: 'custom_2',
    });
    const req = mockReq();
    const res = mockRes();

    await controller.getUserPreferences(req, res);

    expect(res.send).toHaveBeenCalledWith({
      status: true,
      data: {
        theme_mode: 'dark',
        dark_variant: 'oled',
        accent_color: 'teal',
        custom_color_id: 'custom_2',
      },
    });
  });

  it('queries by the logged-in user id', async () => {
    const findOne = mockFindOne(null);
    const req = mockReq();
    const res = mockRes();

    await controller.getUserPreferences(req, res);

    expect(findOne).toHaveBeenCalledWith({ user_id: USER_ID });
  });
});

describe('saveUserPreferences()', () => {
  it('upserts only the whitelisted identifier fields', async () => {
    const findOneAndUpdate = vi.spyOn(UserPreferences, 'findOneAndUpdate').mockResolvedValue({
      theme_mode: 'dark',
      dark_variant: 'midnight',
      accent_color: 'teal',
      custom_color_id: 'custom_1',
    });
    const req = mockReq({
      theme_mode: 'dark',
      dark_variant: 'midnight',
      accent_color: 'teal',
      custom_color_id: 'custom_1',
      // Raw color values must never be persisted — they should be dropped.
      accent: '#FF0000',
      hoverColor: '#000000',
      borderColor: '#123456',
      fullConfig: { some: 'theme' },
    });
    const res = mockRes();

    await controller.saveUserPreferences(req, res);

    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: USER_ID },
      {
        $set: {
          theme_mode: 'dark',
          dark_variant: 'midnight',
          accent_color: 'teal',
          custom_color_id: 'custom_1',
        },
      },
      { new: true, upsert: true, runValidators: true }
    );
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ status: true }));
  });

  it('rejects an invalid theme_mode with 400', async () => {
    const findOneAndUpdate = vi.spyOn(UserPreferences, 'findOneAndUpdate').mockResolvedValue({});
    const req = mockReq({ theme_mode: 'neon' });
    const res = mockRes();

    await controller.saveUserPreferences(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ status: false }));
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects an invalid accent_color with 400', async () => {
    const findOneAndUpdate = vi.spyOn(UserPreferences, 'findOneAndUpdate').mockResolvedValue({});
    const req = mockReq({ accent_color: '#0F9DB5' });
    const res = mockRes();

    await controller.saveUserPreferences(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects an invalid dark_variant with 400', async () => {
    const findOneAndUpdate = vi.spyOn(UserPreferences, 'findOneAndUpdate').mockResolvedValue({});
    const req = mockReq({ dark_variant: 'neon' });
    const res = mockRes();

    await controller.saveUserPreferences(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('rejects a non-identifier custom_color_id with 400', async () => {
    const findOneAndUpdate = vi.spyOn(UserPreferences, 'findOneAndUpdate').mockResolvedValue({});
    const req = mockReq({ custom_color_id: '#0F9DB5' });
    const res = mockRes();

    await controller.saveUserPreferences(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('accepts null custom_color_id (standard accent in use)', async () => {
    const findOneAndUpdate = vi.spyOn(UserPreferences, 'findOneAndUpdate').mockResolvedValue({});
    const req = mockReq({ accent_color: 'blue', custom_color_id: null });
    const res = mockRes();

    await controller.saveUserPreferences(req, res);

    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: USER_ID },
      { $set: { accent_color: 'blue', custom_color_id: null } },
      { new: true, upsert: true, runValidators: true }
    );
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('rejects a request with no valid preference fields', async () => {
    const findOneAndUpdate = vi.spyOn(UserPreferences, 'findOneAndUpdate').mockResolvedValue({});
    const req = mockReq({ someUnrelated: 'value' });
    const res = mockRes();

    await controller.saveUserPreferences(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'No valid preference fields provided' })
    );
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });
});