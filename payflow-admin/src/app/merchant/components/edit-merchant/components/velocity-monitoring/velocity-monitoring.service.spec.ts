import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../../../../environments/environment';
import {
  MerchantMonitoringRules,
  MerchantVelocityLimitsData,
  VelocityPeriod,
  VelocityPeriodUsage,
} from '../../../../../shared/models';
import { ApiError } from '../../../../../shared/services';
import {
  RULE_REFUSED,
  RuleChange,
  VelocityMonitoringService,
  normalizeDomain,
  normalizeIpv4,
  normalizePhone,
} from './velocity-monitoring.service';

const API = environment.apiUrl;
const RULES_URL = `${API}/merchants/mer_1/monitoring-rules`;
const LIMITS_URL = `${API}/merchants/mer_1/velocity-limits`;
const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });

const zero = { threshold: 0, limit: 0 };
function usage(
  used: number,
  limit: number,
  threshold: number,
): Record<VelocityPeriod, VelocityPeriodUsage> {
  const day = {
    used,
    limit,
    threshold,
    windowStart: '2026-12-18T18:30:00.000Z',
    windowEnd: '2026-12-19T18:30:00.000Z',
  };
  const week = {
    ...day,
    used: 0,
    limit: 0,
    threshold: 0,
    windowStart: '2026-12-13T18:30:00.000Z',
    windowEnd: '2026-12-20T18:30:00.000Z',
  };
  return {
    daily: day,
    weekly: week,
    monthly: week,
    quarterly: week,
    halfYearly: week,
    yearly: week,
  };
}

const LIMITS: MerchantVelocityLimitsData = {
  velocityLimits: {
    active: true,
    currency: 'INR',
    periods: {
      daily: { threshold: 400000, limit: 500000 },
      weekly: zero,
      monthly: zero,
      quarterly: zero,
      halfYearly: zero,
      yearly: { threshold: 0, limit: 90000000 },
    },
    perTransaction: {
      card: { threshold: 0, limit: 100050 },
      upi: { threshold: 20000, limit: 0 },
      wallet: zero,
      netbanking: zero,
    },
  },
  usage: usage(410000, 500000, 400000),
  timezone: 'Asia/Kolkata',
  updatedAt: '2026-12-19T10:00:00.000Z',
};

function rules(patch: Partial<MerchantMonitoringRules> = {}): MerchantMonitoringRules {
  return {
    whitelistIps: [],
    blockedEmails: [],
    blockedPhones: [],
    blockedVpas: [],
    blockedDomains: [],
    allowedCurrencies: [],
    ...patch,
  };
}

function validation(issues: { path: string; message: string }[]): ApiError {
  return new ApiError(
    issues[0]?.message ?? 'Invalid',
    400,
    'VALIDATION_ERROR',
    'validation',
    { issues },
    null,
  );
}

describe('VelocityMonitoringService', () => {
  let service: VelocityMonitoringService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(VelocityMonitoringService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  describe('API', () => {
    it('reads the rules, applies a change and saves the whole object wrapped in monitoringRules', async () => {
      const form = service.createRuleForm('blockedEmails', rules(), null);
      form.controls.value.setValue(' Fraud@Example.com ');
      let written: number[] = [];
      const saved = firstValueFrom(
        service.updateRules(
          'mer_1',
          (current) => service.applyRule(current, 'blockedEmails', form, null, current),
          (indexes) => (written = indexes),
        ),
      );
      http
        .expectOne((req) => req.method === 'GET' && req.url === RULES_URL)
        .flush(ok({ monitoringRules: rules({ blockedEmails: ['a@b.com'] }), updatedAt: null }));
      const put = http.expectOne((req) => req.method === 'PUT' && req.url === RULES_URL);
      expect(put.request.body).toEqual({
        monitoringRules: rules({ blockedEmails: ['a@b.com', 'fraud@example.com'] }),
      });
      put.flush(
        ok({
          monitoringRules: put.request.body.monitoringRules,
          updatedAt: '2026-12-19T00:00:00.000Z',
        }),
      );
      expect((await saved).monitoringRules.blockedEmails).toEqual(['a@b.com', 'fraud@example.com']);
      expect(written).toEqual([1]);
    });

    it('sends nothing when the change is refused', async () => {
      const saved = firstValueFrom(
        service.updateRules('mer_1', () => 'This value is already listed.'),
      );
      http.expectOne(RULES_URL).flush(ok({ monitoringRules: rules(), updatedAt: null }));
      await expect(saved).rejects.toMatchObject({
        code: RULE_REFUSED,
        message: 'This value is already listed.',
      });
      http.expectNone((req) => req.method === 'PUT');
    });

    it('loads and saves the velocity limits', async () => {
      const loaded = firstValueFrom(service.loadLimits('mer_1'));
      http.expectOne(LIMITS_URL).flush(ok(LIMITS));
      expect(await loaded).toEqual(LIMITS);

      const body = {
        velocityLimits: {
          active: false,
          periods: LIMITS.velocityLimits.periods,
          perTransaction: LIMITS.velocityLimits.perTransaction,
        },
      };
      const saved = firstValueFrom(service.saveLimits('mer_1', body));
      const put = http.expectOne((req) => req.method === 'PUT' && req.url === LIMITS_URL);
      expect(put.request.body).toEqual(body);
      put.flush(ok(LIMITS));
      expect(await saved).toEqual(LIMITS);
    });
  });

  describe('velocity form', () => {
    it('shows major units (empty for none) and sends minor units without currency', () => {
      const form = service.createVelocityForm();
      service.fillVelocityForm(form, LIMITS);
      const value = form.getRawValue().velocityLimits;
      expect(value.active).toBe(true);
      expect(value.periods.daily).toEqual({ threshold: '4000.00', limit: '5000.00' });
      expect(value.periods.weekly).toEqual({ threshold: '', limit: '' });
      expect(value.perTransaction.card).toEqual({ threshold: '', limit: '1000.50' });

      form.controls.velocityLimits.controls.perTransaction.controls.wallet.controls.limit.setValue(
        '2,500.5',
      );
      const body = service.buildVelocityBody(form);
      expect(body.velocityLimits).not.toHaveProperty('currency');
      expect(body.velocityLimits.periods.daily).toEqual({ threshold: 400000, limit: 500000 });
      expect(body.velocityLimits.periods.weekly).toEqual({ threshold: 0, limit: 0 });
      expect(body.velocityLimits.periods.yearly).toEqual({ threshold: 0, limit: 90000000 });
      expect(body.velocityLimits.perTransaction).toEqual({
        card: { threshold: 0, limit: 100050 },
        upi: { threshold: 20000, limit: 0 },
        wallet: { threshold: 0, limit: 250050 },
        netbanking: { threshold: 0, limit: 0 },
      });
    });

    it('refuses bad amounts and a threshold above its limit', () => {
      const form = service.createVelocityForm();
      const daily = form.controls.velocityLimits.controls.periods.controls.daily;
      daily.controls.threshold.setValue('10.123');
      expect(daily.controls.threshold.hasError('amount')).toBe(true);
      daily.controls.threshold.setValue('600');
      daily.controls.limit.setValue('500');
      expect(daily.hasError('order')).toBe(true);
      expect(service.pairProblem(daily)).toBe('');
      daily.controls.limit.markAsTouched();
      expect(service.pairProblem(daily)).toBe('Threshold must not exceed the limit.');
      daily.controls.limit.setValue('600');
      expect(form.valid).toBe(true);
      daily.controls.limit.setValue('');
      expect(form.valid).toBe(true);
    });

    it('puts issues on their controls and the rest in the banner', () => {
      const form = service.createVelocityForm();
      const message = service.velocityErrorMessage(
        form,
        validation([
          { path: 'velocityLimits.periods.weekly.limit', message: 'weekly limit is wrong' },
          {
            path: 'velocityLimits.perTransaction.card.threshold',
            message: 'card threshold is wrong',
          },
        ]),
      );
      expect(message).toBe('Check the highlighted fields. Nothing was saved.');
      const limits = form.controls.velocityLimits.controls;
      expect(limits.periods.controls.weekly.controls.limit.errors).toEqual({
        server: 'weekly limit is wrong',
      });
      expect(limits.perTransaction.controls.card.controls.threshold.touched).toBe(true);

      expect(
        service.velocityErrorMessage(
          form,
          validation([{ path: 'velocityLimits.currency', message: 'currency is not allowed' }]),
        ),
      ).toBe('currency is not allowed');
      expect(
        service.velocityErrorMessage(
          form,
          new ApiError('Locked', 409, 'RESOURCE_LOCKED', 'conflict', null, null),
        ),
      ).toBe('Someone else is saving these settings. Try again in a moment.');
    });

    it('shows usage per period in India time and flags a reached threshold', () => {
      const views = service.usageViews(LIMITS);
      expect(views.map((view) => view.key)).toEqual([
        'daily',
        'weekly',
        'monthly',
        'quarterly',
        'halfYearly',
        'yearly',
      ]);
      expect(views[0]).toMatchObject({
        window: '19 Dec 2026',
        percent: 82,
        thresholdReached: true,
      });
      expect(views[0].used).toContain('4,100.00');
      expect(views[1]).toMatchObject({
        window: '14 Dec 2026 - 20 Dec 2026',
        limit: 'No limit',
        percent: null,
        thresholdReached: false,
      });
    });

    it('warns when the default currency moved away from the saved limits', () => {
      expect(service.currencyNotice(LIMITS, 'INR')).toBe('');
      expect(service.currencyNotice({ ...LIMITS, updatedAt: null }, 'USD')).toBe('');
      expect(service.currencyNotice(LIMITS, 'USD')).toContain('apply to INR payments only');
    });
  });

  describe('monitoring rules', () => {
    it('normalises values as the API does', () => {
      expect(normalizeIpv4('010.0.0.1')).toBe('10.0.0.1');
      expect(normalizeIpv4('256.0.0.1')).toBeNull();
      expect(normalizePhone('+91 98765 43210')).toBe('919876543210');
      expect(normalizePhone('12-34')).toBeNull();
      expect(normalizePhone('98765x43210')).toBeNull();
      expect(normalizeDomain('https://www.Spam-Mail.com:8080/x')).toBe('spam-mail.com');
      expect(normalizeDomain('localhost')).toBeNull();
    });

    it('validates the value field per list', () => {
      const upi = service.createRuleForm('blockedVpas', rules(), null);
      upi.controls.value.setValue('no-handle');
      expect(upi.controls.value.errors).toEqual({
        invalidValue: 'Enter a UPI ID such as name@bank.',
      });
      upi.controls.value.setValue('Name@Bank');
      expect(upi.valid).toBe(true);

      const ip = service.createRuleForm('whitelistIps', rules(), null);
      ip.controls.value.setValue('10.0.0.9');
      ip.controls.rangeEnd.setValue('10.0.0.1');
      expect(ip.hasError('rangeOrder')).toBe(true);
      ip.controls.rangeEnd.markAsTouched();
      expect(service.rangeProblem(ip)).toBe('Range end must not be lower than the IP address.');

      const currencies = service.createRuleForm('allowedCurrencies', rules(), null);
      expect(currencies.valid).toBe(false);
      currencies.controls.currencies.setValue(['INR', 'USD']);
      expect(currencies.valid).toBe(true);
    });

    it('adds, edits and refuses duplicates in the whitelist', () => {
      const original = rules({
        whitelistIps: [
          { value: '10.0.0.1', rangeEnd: null, active: true },
          { value: '10.0.1.1', rangeEnd: '10.0.1.9', active: false },
        ],
      });
      const add = service.createRuleForm('whitelistIps', original, null);
      add.setValue({ value: '10.0.1.1', rangeEnd: '10.0.1.9', active: true, currencies: [] });
      expect(service.applyRule(original, 'whitelistIps', add, null, original)).toBe(
        'This IP address or range is already listed.',
      );

      add.setValue({ value: '10.0.2.1', rangeEnd: '10.0.2.1', active: true, currencies: [] });
      const added = service.applyRule(original, 'whitelistIps', add, null, original) as RuleChange;
      expect(added.indexes).toEqual([2]);
      expect(added.rules.whitelistIps[2]).toEqual({
        value: '10.0.2.1',
        rangeEnd: null,
        active: true,
      });
      // The tab's copy is never changed.
      expect(original.whitelistIps.length).toBe(2);

      const row = service.rowsOf(original, 'whitelistIps')[1];
      expect(row).toMatchObject({ value: '10.0.1.1', rangeEnd: '10.0.1.9', status: 'Inactive' });
      const edit = service.createRuleForm('whitelistIps', original, row);
      expect(edit.getRawValue()).toMatchObject({
        value: '10.0.1.1',
        rangeEnd: '10.0.1.9',
        active: false,
      });
      edit.controls.active.setValue(true);
      // Someone else added an entry before it meanwhile: the edit finds its entry by value.
      const current = rules({
        whitelistIps: [
          { value: '10.9.9.9', rangeEnd: null, active: true },
          ...original.whitelistIps,
        ],
      });
      const edited = service.applyRule(current, 'whitelistIps', edit, row, original) as RuleChange;
      expect(edited.indexes).toEqual([2]);
      expect(edited.rules.whitelistIps[2]).toEqual({
        value: '10.0.1.1',
        rangeEnd: '10.0.1.9',
        active: true,
      });
    });

    it('stores normalised values, adds currencies and removes entries by value', () => {
      const original = rules({ blockedPhones: ['919876543210'], allowedCurrencies: ['INR'] });
      const phone = service.createRuleForm('blockedPhones', original, null);
      phone.controls.value.setValue('+91 (98765) 43210');
      expect(service.applyRule(original, 'blockedPhones', phone, null, original)).toBe(
        'This value is already listed.',
      );

      const currency = service.createRuleForm('allowedCurrencies', original, null);
      currency.controls.currencies.setValue(['INR', 'AED']);
      const added = service.applyRule(
        original,
        'allowedCurrencies',
        currency,
        null,
        original,
      ) as RuleChange;
      expect(added).toEqual({
        rules: rules({ blockedPhones: ['919876543210'], allowedCurrencies: ['INR', 'AED'] }),
        indexes: [1],
      });

      const row = service.rowsOf(original, 'blockedPhones')[0];
      const removed = service.removeRule(original, 'blockedPhones', row, original) as RuleChange;
      expect(removed.rules.blockedPhones).toEqual([]);
      expect(service.removeRule(rules(), 'blockedPhones', row, original)).toBe(
        'This entry was already removed.',
      );
    });

    it('maps issues on the written entries to the form, others to the banner', () => {
      const form = service.createRuleForm('whitelistIps', rules(), null);
      const issues = service.ruleIssues(
        validation([
          { path: 'monitoringRules.whitelistIps.2.rangeEnd', message: 'range end is lower' },
          { path: 'monitoringRules.whitelistIps.2', message: 'repeats entry 0' },
          { path: 'monitoringRules.whitelistIps.0.value', message: 'old entry is wrong' },
        ]),
        'whitelistIps',
        [2],
      );
      expect(issues.map((issue) => issue.field)).toEqual(['rangeEnd', 'value', null]);
      expect(service.applyRuleIssues(form, issues)).toBe('old entry is wrong');
      expect(form.controls.rangeEnd.errors).toEqual({ server: 'range end is lower' });

      expect(
        service.ruleIssues(
          validation([{ path: 'monitoringRules.allowedCurrencies.1', message: 'bad' }]),
          'allowedCurrencies',
          [1],
        ),
      ).toEqual([{ field: 'currencies', message: 'bad' }]);
      expect(
        service.ruleIssues(
          new ApiError('Merchant not found', 404, 'MERCHANT_NOT_FOUND', 'not_found', null, null),
          'blockedEmails',
          [0],
        ),
      ).toEqual([{ field: null, message: 'Merchant not found' }]);
    });

    it('counts the entries for the cards', () => {
      const counts = service.counts(
        rules({
          whitelistIps: [
            { value: '10.0.0.1', rangeEnd: null, active: true },
            { value: '10.0.0.2', rangeEnd: null, active: false },
          ],
          blockedEmails: ['a@b.com'],
        }),
      );
      expect(counts.whitelistIps).toBe('Active 1 · Inactive 1');
      expect(counts.blockedEmails).toBe('1 entry');
      expect(counts.blockedPhones).toBe('0 entries');
      expect(counts.allowedCurrencies).toBe('Every currency');
    });
  });
});
