import { beforeEach, describe, expect, it } from 'vitest';
import { OtherSettingsComponent } from './other-settings.component';

/**
 * Edge-case tests for Payload Keys validation (Pay-In and Custom Report).
 * The component is created without TestBed so no DI providers are needed.
 */
describe('OtherSettingsComponent - Payload Keys validation', () => {
  let c: any;

  beforeEach(() => {
    c = Object.create(OtherSettingsComponent.prototype);
    c.customer = {};
    c.hashFieldErrors = { payload: null, secret: null, payout_payload: null, payout_secret: null, custom_report_payload: null };
  });

  const payIn = (v: string) => { c.onHashPayloadChange(v); return c.hashFieldErrors.payload as string | null; };
  const report = (v: string) => { c.onCustomReportHashPayloadChange(v); return c.hashFieldErrors.custom_report_payload as string | null; };

  describe('Pay-In', () => {
    ['mid|password|merchant_order_token|amount', 'amount', 'api_key|curr_code',
      'additional_info', 'additional_info.cust_id', 'cust_id',
      'additional_info.point_conversion_details.destination.conversion_ratio',
      'additional_info.card_token_details.enc_card_token_details',
    ].forEach(v => it(`accepts "${v}"`, () => expect(payIn(v)).toBeNull()));

    it('accepts empty / whitespace-only (emptiness is handled on save)', () => {
      expect(payIn('')).toBeNull();
      expect(payIn('   ')).toBeNull();
      expect(payIn(undefined as any)).toBeNull();
      expect(payIn(null as any)).toBeNull();
    });

    it('rejects unknown key amount1', () => expect(payIn('amount1')).toContain('"amount1" is not a valid key'));
    it('lists multiple unknown keys once each', () => {
      const e = payIn('foo|amount|foo|bar')!;
      expect(e).toContain('"foo", "bar" are not valid keys');
    });
    it('is case sensitive', () => expect(payIn('Amount')).toContain('not a valid key'));
    it('rejects hash and system-added keys', () => {
      ['hash', 'merchant', 'velocity_score', 'base_currency', 'is_pii', 'mask_email']
        .forEach(k => expect(payIn(k)).toContain('not a valid key'));
    });
    it('rejects invalid sub-key paths', () => {
      expect(payIn('additional_info.nope')).toContain('not a valid key');
      expect(payIn('additional_info.module.nope')).toContain('not a valid key');
    });
    it('rejects spaces', () => {
      expect(payIn('amount| api_key')).toBe('Payload Keys must not contain spaces.');
      expect(payIn('amount |api_key')).toBe('Payload Keys must not contain spaces.');
      expect(payIn('curr code')).toBe('Payload Keys must not contain spaces.');
    });
    it('rejects leading / trailing pipe', () => {
      expect(payIn('|amount')).toContain('start or end');
      expect(payIn('amount|')).toContain('start or end');
      expect(payIn('|')).toContain('start or end');
    });
    it('rejects empty keys', () => expect(payIn('amount||api_key')).toContain('empty keys'));
    it('rejects duplicates', () => expect(payIn('amount|api_key|amount')).toBe('Duplicate key(s): amount.'));
    it('rejects the secret_key token (added automatically)', () => expect(payIn('amount|secret_key')).toContain('not a valid key'));
    it('rejects custom-report-only keys', () => expect(payIn('fromdate')).toContain('not a valid key'));

    it('clears the error once corrected', () => {
      expect(payIn('amount1')).not.toBeNull();
      expect(payIn('amount')).toBeNull();
    });
    it('still validates when hash validation switch is off', () => {
      c.customer.enable_hash_validation = false;
      expect(payIn('amount1')).not.toBeNull();
    });
    it('builds hash_payload with trailing |secret_key', () => {
      payIn('mid|amount');
      expect(c.customer.hash_payload).toBe('mid|amount|secret_key');
    });
  });

  describe('Custom Report', () => {
    ['mid|password|fromdate|todate', 'fromdate', 'todate|mid'].forEach(v =>
      it(`accepts "${v}"`, () => expect(report(v)).toBeNull()));

    it('accepts empty', () => {
      expect(report('')).toBeNull();
      expect(report('  ')).toBeNull();
    });
    it('rejects old from_date/to_date', () => expect(report('mid|from_date|to_date')).toContain('"from_date", "to_date" are not valid keys'));
    it('rejects Pay-In keys', () => expect(report('amount')).toContain('"amount" is not a valid key'));
    it('example in message is custom-report specific', () => expect(report('x')).toContain('mid|password|fromdate|todate'));
    it('rejects spaces, pipes, empties, duplicates', () => {
      expect(report('mid| password')).toContain('spaces');
      expect(report('|mid')).toContain('start or end');
      expect(report('mid|')).toContain('start or end');
      expect(report('mid||todate')).toContain('empty keys');
      expect(report('mid|mid')).toBe('Duplicate key(s): mid.');
    });
    it('is case sensitive', () => expect(report('FromDate')).toContain('not a valid key'));
    it('clears when corrected', () => {
      expect(report('from_date')).not.toBeNull();
      expect(report('fromdate')).toBeNull();
    });
    it('builds custom_report_hash_payload only when non-empty', () => {
      report('mid|todate');
      expect(c.customer.custom_report_hash_payload).toBe('mid|todate|secret_key');
      report('');
      expect(c.customer.custom_report_hash_payload).toBe('');
    });
  });
});
