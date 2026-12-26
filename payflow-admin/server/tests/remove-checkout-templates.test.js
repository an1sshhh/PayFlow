/** Taking the deleted checkout pages out of the stored template ids (services/startupMigrations.js). */
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

const { removeCheckoutTemplates, REMOVED_CHECKOUT_TEMPLATES } = require('../services/startupMigrations');

describe('removeCheckoutTemplates', () => {
  it('deletes the list rows, clears them on merchants and refills an empty list', async () => {
    const MerchantTemplate = { deleteMany: vi.fn(async () => ({ deletedCount: 2 })) };
    const Merchant = { updateMany: vi.fn(async () => ({ modifiedCount: 1 })) };
    const seed = vi.fn(async () => {});
    const summary = await removeCheckoutTemplates(MerchantTemplate, Merchant, seed);
    expect(MerchantTemplate.deleteMany).toHaveBeenCalledWith({ id: { $in: REMOVED_CHECKOUT_TEMPLATES } });
    expect(Merchant.updateMany).toHaveBeenCalledWith(
      { template: { $in: REMOVED_CHECKOUT_TEMPLATES } }, { $unset: { template: '' } });
    expect(seed).toHaveBeenCalledTimes(1);
    expect(summary).toContain('removed 2');
  });

  it('names only pages that are gone from the payment server', () => {
    const views = path.join(__dirname, '../../../payflow-payments/views');
    for (const id of REMOVED_CHECKOUT_TEMPLATES) expect(fs.existsSync(path.join(views, `${id}.ejs`)), id).toBe(false);
  });
});
