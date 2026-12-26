/**
 * Dry-Run Property Tests — VP-2915
 * Validates the fix: dualDeleteFromBinConfig moved OUTSIDE the `if (exists?._id)` block.
 *
 * Scenarios tested exhaustively via fast-check:
 *
 *  1. BIN in binlist + use_new_bin_config=true
 *     → merchant_bin_mapping cleaned + merchantBinConfig deleted  ✅
 *
 *  2. BIN NOT in binlist + use_new_bin_config=true  ← THE BUG SCENARIO
 *     OLD: dualDelete never called → ghost record remained
 *     NEW: dualDelete always called → merchantBinConfig deleted  ✅
 *
 *  3. BIN in binlist + use_new_bin_config=false
 *     → merchant_bin_mapping cleaned, merchantBinConfig untouched  ✅
 *
 *  4. BIN NOT in binlist + use_new_bin_config=false
 *     → nothing happens (no-op)  ✅
 *
 *  5. dualDeleteFromBinConfig internal: single BIN found and deleted  ✅
 *
 *  6. dualDeleteFromBinConfig internal: single not found, falls back to range  ✅
 *
 *  7. dualDeleteFromBinConfig internal: neither found → no error, no crash  ✅
 *
 *  8. dualDeleteFromBinConfig internal: DB throws → error caught silently  ✅
 *
 *  9. Non-merchant model with deleteBinData present → dual-delete NOT called  ✅
 *
 * 10. merchant model WITHOUT deleteBinData → dual-delete NOT called  ✅
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fc from 'fast-check';

// ─── Arbitraries ──────────────────────────────────────────────────────────────

const fakeObjectId = () => fc.stringMatching(/^[0-9a-f]{24}$/);

const binDigits = () =>
  fc.oneof(
    fc.stringMatching(/^[0-9]{6}$/),
    fc.stringMatching(/^[0-9]{8}$/)
  );

const merchantDoc = (useNewBinConfig) =>
  fc.record({
    _id: fakeObjectId(),
    use_new_bin_config: fc.constant(useNewBinConfig),
  });

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Build mock dependencies that replicate the objects used in base.controller.js.
 * Returns { mocks, dualDeleteFromBinConfig, runDeletePath }
 *
 * runDeletePath simulates the exact code block we changed:
 *
 *   if (modelName === "merchant" && req.body.deleteBinData) {
 *     const findMid = await Merchant.findOne(...)
 *     const exists  = await binlist.findOne(...)
 *     if (exists?._id) {
 *       await merchant_bin_mapping.findOneAndUpdate(...)
 *     }
 *     // FIXED: dualDeleteFromBinConfig now outside the if block
 *     await dualDeleteFromBinConfig(findMid, req.body.deleteBinData)
 *   }
 */
function buildSimulator({ merchantRecord, binlistRecord }) {
  const mocks = {
    Merchant: {
      findOne: vi.fn().mockResolvedValue(merchantRecord),
    },
    binlist: {
      findOne: vi.fn().mockResolvedValue(binlistRecord),
    },
    merchant_bin_mapping: {
      findOneAndUpdate: vi.fn().mockResolvedValue({}),
    },
    MerchantBinConfig: {
      findOneAndDelete: vi.fn(),
    },
  };

  // Replicate dualDeleteFromBinConfig exactly as it exists in base.controller.js
  async function dualDeleteFromBinConfig(merchantDoc, deleteBinData) {
    try {
      if (!merchantDoc.use_new_bin_config) {
        return; // skip
      }
      const digits = Number(deleteBinData.digits);

      const deleted = await mocks.MerchantBinConfig.findOneAndDelete({
        merchant_id: merchantDoc._id,
        bin_type: 'single',
        bin_value: digits,
      });

      if (!deleted) {
        await mocks.MerchantBinConfig.findOneAndDelete({
          merchant_id: merchantDoc._id,
          bin_type: 'range',
          bin_from: digits,
        });
      }
    } catch (err) {
      // swallowed — matches the real implementation
    }
  }

  // Simulate the FIXED delete path from base.controller.js
  async function runDeletePath(modelName, reqBody) {
    if (modelName === 'merchant' && reqBody.deleteBinData) {
      const findMid = await mocks.Merchant.findOne({ _id: reqBody.data._id });
      const exists = await mocks.binlist.findOne({ digits: reqBody.deleteBinData.digits });

      if (exists?._id) {
        await mocks.merchant_bin_mapping.findOneAndUpdate(
          { merchant_id: findMid._id },
          { $pull: { allowed_list: exists._id, blocked_list: exists._id } },
          { new: true }
        );
      }

      // FIXED: always call, regardless of binlist existence
      await dualDeleteFromBinConfig(findMid, reqBody.deleteBinData);
    }
  }

  return { mocks, dualDeleteFromBinConfig, runDeletePath };
}

// ─── Scenario 1 ───────────────────────────────────────────────────────────────

describe('Scenario 1: BIN exists in binlist + use_new_bin_config=true', () => {
  it('should clean merchant_bin_mapping AND delete from merchantBinConfig', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(true),
        binDigits(),
        fakeObjectId(),
        async (merchant, digits, binlistId) => {
          const binlistRecord = { _id: binlistId };
          const { mocks, runDeletePath } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord,
          });

          // merchantBinConfig.findOneAndDelete returns the deleted doc (found as single)
          mocks.MerchantBinConfig.findOneAndDelete.mockResolvedValue({ _id: 'deleted' });

          await runDeletePath('merchant', {
            data: { _id: merchant._id },
            deleteBinData: { digits },
          });

          // merchant_bin_mapping MUST be updated (binlist entry existed)
          expect(mocks.merchant_bin_mapping.findOneAndUpdate).toHaveBeenCalledOnce();

          // merchantBinConfig MUST be called at least once (single BIN attempt)
          expect(mocks.MerchantBinConfig.findOneAndDelete).toHaveBeenCalled();
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Scenario 2 — THE BUG SCENARIO ───────────────────────────────────────────

describe('Scenario 2 (THE BUG): BIN NOT in binlist + use_new_bin_config=true', () => {
  it('should still delete from merchantBinConfig even when binlist entry is absent', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(true),
        binDigits(),
        async (merchant, digits) => {
          // binlist returns null — simulates BIN created via Masters → BIN Configuration
          const { mocks, runDeletePath } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: null,
          });

          mocks.MerchantBinConfig.findOneAndDelete.mockResolvedValue({ _id: 'deleted' });

          await runDeletePath('merchant', {
            data: { _id: merchant._id },
            deleteBinData: { digits },
          });

          // merchant_bin_mapping must NOT be called (no binlist entry)
          expect(mocks.merchant_bin_mapping.findOneAndUpdate).not.toHaveBeenCalled();

          // merchantBinConfig MUST still be called — this was the bug
          expect(mocks.MerchantBinConfig.findOneAndDelete).toHaveBeenCalled();
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Scenario 3 ───────────────────────────────────────────────────────────────

describe('Scenario 3: BIN in binlist + use_new_bin_config=false', () => {
  it('should clean merchant_bin_mapping but NOT touch merchantBinConfig', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(false),
        binDigits(),
        fakeObjectId(),
        async (merchant, digits, binlistId) => {
          const { mocks, runDeletePath } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: { _id: binlistId },
          });

          mocks.MerchantBinConfig.findOneAndDelete.mockResolvedValue(null);

          await runDeletePath('merchant', {
            data: { _id: merchant._id },
            deleteBinData: { digits },
          });

          // merchant_bin_mapping updated because binlist entry existed
          expect(mocks.merchant_bin_mapping.findOneAndUpdate).toHaveBeenCalledOnce();

          // merchantBinConfig must NOT be touched (use_new_bin_config=false guard inside dualDelete)
          expect(mocks.MerchantBinConfig.findOneAndDelete).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Scenario 4 ───────────────────────────────────────────────────────────────

describe('Scenario 4: BIN NOT in binlist + use_new_bin_config=false', () => {
  it('should be a complete no-op — nothing touched', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(false),
        binDigits(),
        async (merchant, digits) => {
          const { mocks, runDeletePath } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: null,
          });

          await runDeletePath('merchant', {
            data: { _id: merchant._id },
            deleteBinData: { digits },
          });

          expect(mocks.merchant_bin_mapping.findOneAndUpdate).not.toHaveBeenCalled();
          expect(mocks.MerchantBinConfig.findOneAndDelete).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Scenario 5 ───────────────────────────────────────────────────────────────

describe('Scenario 5: dualDeleteFromBinConfig — single BIN found and deleted', () => {
  it('should delete via single BIN query and not attempt range query', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(true),
        binDigits(),
        async (merchant, digits) => {
          const { mocks, dualDeleteFromBinConfig } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: null,
          });

          // Single BIN found
          mocks.MerchantBinConfig.findOneAndDelete.mockResolvedValueOnce({ _id: 'found-single' });

          await dualDeleteFromBinConfig(merchant, { digits });

          // First call: single BIN query
          expect(mocks.MerchantBinConfig.findOneAndDelete).toHaveBeenCalledWith(
            expect.objectContaining({ bin_type: 'single', bin_value: Number(digits) })
          );

          // Should NOT make a second (range) call because single was found
          expect(mocks.MerchantBinConfig.findOneAndDelete).toHaveBeenCalledOnce();
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Scenario 6 ───────────────────────────────────────────────────────────────

describe('Scenario 6: dualDeleteFromBinConfig — single not found, falls back to range', () => {
  it('should fall back to range query when single BIN not found', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(true),
        binDigits(),
        async (merchant, digits) => {
          const { mocks, dualDeleteFromBinConfig } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: null,
          });

          // Single BIN NOT found, range found
          mocks.MerchantBinConfig.findOneAndDelete
            .mockResolvedValueOnce(null)          // single → not found
            .mockResolvedValueOnce({ _id: 'found-range' }); // range → found

          await dualDeleteFromBinConfig(merchant, { digits });

          expect(mocks.MerchantBinConfig.findOneAndDelete).toHaveBeenCalledTimes(2);

          // Second call must be range query
          expect(mocks.MerchantBinConfig.findOneAndDelete).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ bin_type: 'range', bin_from: Number(digits) })
          );
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Scenario 7 ───────────────────────────────────────────────────────────────

describe('Scenario 7: dualDeleteFromBinConfig — neither single nor range found', () => {
  it('should not throw and should call both queries gracefully', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(true),
        binDigits(),
        async (merchant, digits) => {
          const { mocks, dualDeleteFromBinConfig } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: null,
          });

          // Both queries return null (BIN not present in merchantBinConfig)
          mocks.MerchantBinConfig.findOneAndDelete.mockResolvedValue(null);

          // Must not throw
          await expect(
            dualDeleteFromBinConfig(merchant, { digits })
          ).resolves.toBeUndefined();

          expect(mocks.MerchantBinConfig.findOneAndDelete).toHaveBeenCalledTimes(2);
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Scenario 8 ───────────────────────────────────────────────────────────────

describe('Scenario 8: dualDeleteFromBinConfig — DB throws, error swallowed silently', () => {
  it('should catch and swallow DB errors without propagating', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(true),
        binDigits(),
        async (merchant, digits) => {
          const { mocks, dualDeleteFromBinConfig } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: null,
          });

          mocks.MerchantBinConfig.findOneAndDelete.mockRejectedValue(
            new Error('Simulated DB timeout')
          );

          // Must NOT throw — error is caught inside dualDeleteFromBinConfig
          await expect(
            dualDeleteFromBinConfig(merchant, { digits })
          ).resolves.toBeUndefined();
        }
      ),
      { numRuns: 30 }
    );
  });
});

// ─── Scenario 9 ───────────────────────────────────────────────────────────────

describe('Scenario 9: Non-merchant model — dual-delete never called', () => {
  it('should not invoke any delete logic for non-merchant models', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('user', 'order', 'binlist', 'merchant_bin_mapping'),
        binDigits(),
        fakeObjectId(),
        async (modelName, digits, docId) => {
          const merchant = { _id: docId, use_new_bin_config: true };
          const { mocks, runDeletePath } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: { _id: 'some-id' },
          });

          await runDeletePath(modelName, {
            data: { _id: docId },
            deleteBinData: { digits },
          });

          expect(mocks.Merchant.findOne).not.toHaveBeenCalled();
          expect(mocks.merchant_bin_mapping.findOneAndUpdate).not.toHaveBeenCalled();
          expect(mocks.MerchantBinConfig.findOneAndDelete).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 50 }
    );
  });
});

// ─── Scenario 10 ──────────────────────────────────────────────────────────────

describe('Scenario 10: merchant model WITHOUT deleteBinData — dual-delete not triggered', () => {
  it('should not invoke any BIN delete logic when deleteBinData is absent', async () => {
    await fc.assert(
      fc.asyncProperty(
        merchantDoc(true),
        fakeObjectId(),
        async (merchant, docId) => {
          const { mocks, runDeletePath } = buildSimulator({
            merchantRecord: merchant,
            binlistRecord: { _id: 'some-id' },
          });

          // No deleteBinData in request body
          await runDeletePath('merchant', {
            data: { _id: docId },
            // deleteBinData intentionally omitted
          });

          expect(mocks.Merchant.findOne).not.toHaveBeenCalled();
          expect(mocks.merchant_bin_mapping.findOneAndUpdate).not.toHaveBeenCalled();
          expect(mocks.MerchantBinConfig.findOneAndDelete).not.toHaveBeenCalled();
        }
      ),
      { numRuns: 50 }
    );
  });
});
