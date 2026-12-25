import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../environments/environment';
import { Gateway, GatewayServicesResponse } from '../shared/models';
import {
  AcquirerConfigService,
  integerValidator,
  profileStatusOf,
  profileStatusToWire,
} from './acquirer-config.service';
import { createAcquirerForm, syncFeeControls } from './components/edit-acquirer/acquirer-form';
import {
  createAcquirerProfileForm,
  createMethodGroup,
  createStatusMappingGroup,
} from './components/edit-acquirer/acquirer-profile-form';
import { applyServerIssues } from '../shared/utils';
import { SKIP_ERROR_TOAST } from '../shared/services/http-context';
import { amountValidator, paginateRows, percentValidator } from '../shared/utils';

const GATEWAY: Gateway = {
  id: 'gw_1',
  code: 'first_acquirer',
  name: 'First',
  description: '',
  enabled: true,
  priority: 2,
  supportedMethods: ['card', 'wallet'],
  supportedCurrencies: ['INR', 'USD'],
  fees: {
    card: { percentBps: 290, fixed: 300 },
    upi: null,
    netbanking: null,
    wallet: { percentBps: 290, fixed: 300 },
  },
  limits: { minAmount: 5000, maxAmount: 100000000 },
  configuration: null,
  health: {
    status: 'UP',
    lastCheckedAt: null,
    lastUpAt: null,
    lastDownAt: null,
    consecutiveFailures: 0,
    consecutiveSuccesses: 0,
    lastLatencyMs: null,
    lastError: null,
  },
  circuit: {
    state: 'CLOSED',
    consecutiveFailures: 0,
    openedAt: null,
    nextProbeAt: null,
    lastTransitionAt: null,
    reason: null,
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('AcquirerConfigService', () => {
  let service: AcquirerConfigService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(withInterceptorsFromDi()), provideHttpClientTesting()],
    });
    service = TestBed.inject(AcquirerConfigService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('maps acquirers to Acquirer Management rows, by priority', () => {
    const rows = service.toRows([
      GATEWAY,
      {
        ...GATEWAY,
        id: 'gw_2',
        code: 'second_acquirer',
        name: 'Second',
        priority: 1,
        enabled: false,
        supportedCurrencies: [],
      },
    ]);
    expect(rows).toEqual([
      {
        id: 'gw_2',
        code: 'second_acquirer',
        name: 'Second',
        baseCurrency: '-',
        priority: 1,
        status: 'SUSPENDED',
      },
      {
        id: 'gw_1',
        code: 'first_acquirer',
        name: 'First',
        baseCurrency: 'INR, USD',
        priority: 2,
        status: 'ACTIVE',
      },
    ]);
  });

  it('reads the InActive status from the saved settings', () => {
    const rows = service.toRows(
      [
        GATEWAY,
        { ...GATEWAY, id: 'gw_2', code: 'second_acquirer', name: 'Second', enabled: false },
        { ...GATEWAY, id: 'gw_3', code: 'third_acquirer', name: 'Third', enabled: false },
      ],
      {
        first_acquirer: { type: 'api', status: true },
        second_acquirer: { status: null },
        third_acquirer: { status: false },
      },
    );
    const byCode = Object.fromEntries(rows.map((row) => [row.code, row]));
    expect(byCode['first_acquirer'].status).toBe('ACTIVE');
    expect(byCode['second_acquirer'].status).toBe('INACTIVE');
    expect(byCode['third_acquirer'].status).toBe('SUSPENDED');
    expect(profileStatusOf(true, null)).toBe('active');
    expect(profileStatusOf(false, undefined)).toBe('suspended');
    expect(profileStatusToWire('inactive')).toBeNull();
    expect(profileStatusToWire('suspended')).toBe(false);
  });

  it('filters by status, code and name in the browser, case-insensitive', () => {
    const rows = service.toRows([
      GATEWAY,
      { ...GATEWAY, id: 'gw_2', code: 'second_acquirer', name: 'Second', enabled: false },
    ]);
    expect(service.filterRows(rows, { status: null, code: '', name: '' })).toHaveLength(2);
    expect(
      service.filterRows(rows, { status: 'SUSPENDED', code: '', name: '' }).map((row) => row.code),
    ).toEqual(['second_acquirer']);
    expect(
      service.filterRows(rows, { status: null, code: 'FIRST', name: '' }).map((row) => row.code),
    ).toEqual(['first_acquirer']);
    expect(service.filterRows(rows, { status: 'ACTIVE', code: '', name: 'sec' })).toEqual([]);
  });

  it('paginates rows held in memory and clamps the page', () => {
    const rows = Array.from({ length: 23 }, (_, index) => index);
    expect(paginateRows(rows, 1, 10)).toEqual({
      rows: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      pagination: { currentPage: 1, limit: 10, totalPages: 3, totalItems: 23 },
    });
    expect(paginateRows(rows, 3, 10).rows).toEqual([20, 21, 22]);
    expect(paginateRows(rows, 9, 10).pagination.currentPage).toBe(3);
    expect(paginateRows([], 1, 10).pagination).toEqual({
      currentPage: 1,
      limit: 10,
      totalPages: 1,
      totalItems: 0,
    });
  });

  it('round-trips the edit form without floating point maths; unselected services send null', () => {
    const form = service.toForm(GATEWAY);
    expect(form.services).toEqual({ card: true, upi: false, netbanking: false, wallet: true });
    expect(form.fees.card).toEqual({ percent: '2.90', fixed: '3.00' });
    expect(form.minAmount).toBe('50.00');
    expect(form.currencies).toEqual(['INR', 'USD']);

    form.services.upi = true;
    form.fees.upi = { percent: '0.5', fixed: '' };
    form.services.wallet = false;
    form.maxAmount = '2,50,000.75';
    form.name = '  First Acquirer India  ';
    form.enabled = false;
    const body = service.buildUpdate(form);
    expect(body.name).toBe('First Acquirer India');
    expect(body.enabled).toBe(false);
    expect(body.supportedMethods).toEqual(['card', 'upi']);
    expect(body.fees).toEqual({
      card: { percentBps: 290, fixed: 300 },
      upi: { percentBps: 50, fixed: 0 },
      netbanking: null,
      wallet: null,
    });
    expect(body.limits).toEqual({ minAmount: 5000, maxAmount: 25000075 });
    expect(body.priority).toBe(2);
    expect(body.supportedCurrencies).toEqual(['INR', 'USD']);
  });

  it('lists the selected services in form order', () => {
    expect(service.selectedServices({ netbanking: true, card: true, wallet: false })).toEqual([
      'card',
      'netbanking',
    ]);
  });

  it('describes fees', () => {
    expect(service.feeText(GATEWAY.fees.card)).toBe('2.90% + ₹3.00');
    expect(service.feeText(null)).toBe('Not offered');
  });

  it('translates API issue paths to form controls', () => {
    expect(
      service
        .toFormIssues([
          { path: 'limits.minAmount', message: 'a' },
          { path: 'limits', message: 'b' },
          { path: 'fees.card.percentBps', message: 'c' },
          { path: 'supportedCurrencies.0', message: 'd' },
          { path: 'supportedMethods', message: 'e' },
        ])
        .map((issue) => issue.path),
    ).toEqual(['minAmount', 'maxAmount', 'fees.card.percent', 'currencies', 'supportedMethods']);
  });

  it('validates amounts, percentages and whole numbers typed by the user', () => {
    expect(amountValidator(new FormControl('5,000.50'))).toBeNull();
    expect(amountValidator(new FormControl('5.505'))).toEqual({ amount: true });
    expect(amountValidator(new FormControl(''))).toBeNull();
    expect(percentValidator(new FormControl('100'))).toBeNull();
    expect(percentValidator(new FormControl('100.01'))).not.toBeNull();
    expect(integerValidator(new FormControl(3))).toBeNull();
    expect(integerValidator(new FormControl(2.5))).not.toBeNull();
  });

  it('requires a service and limits in order, and validates fees of selected services only', () => {
    const form = createAcquirerForm();
    form.reset(service.toForm(GATEWAY));
    for (const method of ['card', 'upi', 'netbanking', 'wallet'] as const) {
      syncFeeControls(form, method, form.controls.services.controls[method].value);
    }
    expect(form.valid).toBe(true);

    form.controls.services.controls.upi.setValue(true);
    syncFeeControls(form, 'upi', true);
    expect(form.controls.fees.controls.upi.controls.percent.hasError('required')).toBe(true);
    expect(form.valid).toBe(false);
    syncFeeControls(form, 'upi', false);
    form.controls.services.controls.upi.setValue(false);
    expect(form.valid).toBe(true);

    form.controls.services.setValue({ card: false, upi: false, netbanking: false, wallet: false });
    expect(form.hasError('noService')).toBe(true);
    form.controls.services.controls.card.setValue(true);
    form.controls.minAmount.setValue('500');
    form.controls.maxAmount.setValue('100');
    expect(form.hasError('limits')).toBe(true);
  });

  it('sends the PATCH quietly so the modal shows the error itself', async () => {
    const pending = firstValueFrom(service.update('first_acquirer', { enabled: false }));
    const request = http.expectOne(`${environment.apiUrl}/gateways/first_acquirer`);
    expect(request.request.method).toBe('PATCH');
    expect(request.request.body).toEqual({ enabled: false });
    request.flush({
      status: true,
      message: 'Gateway updated',
      data: { ...GATEWAY, enabled: false },
      error: null,
    });
    expect((await pending).data.enabled).toBe(false);
  });

  it('creates a credentials-only acquirer with a quiet POST to gateways', async () => {
    const body = {
      code: 'new_acquirer',
      name: 'New acquirer',
      description: 'Credentials only',
      extraCredentialFields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }],
    };
    const pending = firstValueFrom(service.create(body));
    const request = http.expectOne(`${environment.apiUrl}/gateways`);
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(body);
    expect(request.request.context.get(SKIP_ERROR_TOAST)).toBe(true);
    request.flush(
      {
        status: true,
        message: 'Gateway created',
        data: { ...GATEWAY, code: 'new_acquirer', name: 'New acquirer', enabled: false, credentialsOnly: true },
        error: null,
      },
      { status: 201, statusText: 'Created' },
    );
    const created = (await pending).data;
    expect(created.code).toBe('new_acquirer');
    expect(created.credentialsOnly).toBe(true);
  });

  it('builds the create body: lower-case code, trimmed text, no blank description', () => {
    expect(service.buildCreate({ code: ' Acme_Pay ', name: ' Acme Pay ', description: '  ' })).toEqual({
      code: 'acme_pay',
      name: 'Acme Pay',
    });
    expect(
      service.buildCreate({ code: 'acme_pay', name: 'Acme Pay', description: ' Onboarded from the panel ' }),
    ).toEqual({ code: 'acme_pay', name: 'Acme Pay', description: 'Onboarded from the panel' });
  });

  it('marks only credentials-only acquirers in the list rows', () => {
    const rows = service.toRows([
      GATEWAY,
      { ...GATEWAY, id: 'gw_2', code: 'second_acquirer', credentialsOnly: true },
      { ...GATEWAY, id: 'gw_3', code: 'third_acquirer', credentialsOnly: false },
    ]);
    expect(rows.map((row) => row.credentialsOnly)).toEqual([undefined, true, undefined]);
  });

  it('charts attempts still waiting for the acquirer as pending, so the chart matches the totals', () => {
    const chart = service.metricsChart({
      gatewayCode: 'first_acquirer',
      windowMinutes: 60,
      method: null,
      totals: {
        attempts: 5,
        success: 1,
        declined: 1,
        gatewayErrors: 0,
        timeouts: 0,
        pending: 3,
        successRate: 0.5,
        smoothedSuccessRate: 0.85,
        avgLatencyMs: 300,
        maxLatencyMs: 400,
        amountSuccess: 1000,
      },
      byMethod: [],
      series: [
        {
          bucketStart: '2026-12-12T07:10:00.000Z',
          attempts: 2,
          success: 0,
          declined: 0,
          gatewayErrors: 0,
          timeouts: 0,
          avgLatencyMs: 0,
        },
        {
          bucketStart: '2026-12-12T07:20:00.000Z',
          attempts: 3,
          success: 1,
          declined: 1,
          gatewayErrors: 0,
          timeouts: 0,
          avgLatencyMs: 300,
        },
      ],
    });
    const pendingSeries = chart.volume.find((series) => series.name === 'Pending');
    expect(pendingSeries?.data).toEqual([2, 1]);
    expect(pendingSeries?.stack).toBe('attempts');
    const stacked = chart.categories.map((_, index) =>
      chart.volume.reduce((sum, series) => sum + (series.data[index] ?? 0), 0),
    );
    expect(stacked).toEqual([2, 3]);
  });

  // ── Status Coding Mapping ────────────────────────────────────────────────

  const MAPPING = {
    gatewayCode: 'first_acquirer',
    mappings: [
      { acquirerCode: 'captured', transactionCode: '', statusCode: 'TXN_SUCCESS', description: 'Paid' },
    ],
    updatedAt: '2026-01-02T00:00:00.000Z',
  };
  const INTEGRATIONS = [
    {
      code: 'first_acquirer',
      name: 'First',
      usesMerchantCredentials: true,
    credentialFields: [],
      statusCodes: [
        { code: 'captured', description: 'Captured' },
        { code: 'failed', description: 'Failed' },
      ],
    },
  ];
  const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });

  it('loads the mapping, the status code options and the integrations quietly, each on its own', async () => {
    const pending = firstValueFrom(service.loadMappingBundle('first_acquirer'));
    const mapping = http.expectOne(`${environment.apiUrl}/gateways/first_acquirer/status-mapping`);
    const options = http.expectOne(`${environment.apiUrl}/status-codes/options`);
    const integrations = http.expectOne(`${environment.apiUrl}/gateways/integrations`);
    for (const request of [mapping, options, integrations]) {
      expect(request.request.method).toBe('GET');
      expect(request.request.context.get(SKIP_ERROR_TOAST)).toBe(true);
    }
    mapping.flush(ok(MAPPING));
    options.flush(
      { status: false, message: 'Server error', data: null, error: { code: 'INTERNAL', type: 'SERVER', details: null } },
      { status: 500, statusText: 'Server Error' },
    );
    integrations.flush(ok(INTEGRATIONS));
    const bundle = await pending;
    expect(bundle.mapping).toEqual(MAPPING);
    expect(bundle.mappingLoaded).toBe(true);
    expect(bundle.statusCodes).toEqual([]);
    expect(bundle.integrations).toEqual(INTEGRATIONS);
    expect(bundle.error).toBe('Server error');
  });

  it('does not read a mapping for a new acquirer, and a failed mapping GET blocks only the mapping', async () => {
    const create = firstValueFrom(service.loadMappingBundle(null));
    http.expectNone(`${environment.apiUrl}/gateways/null/status-mapping`);
    http.expectOne(`${environment.apiUrl}/status-codes/options`).flush(ok([]));
    http.expectOne(`${environment.apiUrl}/gateways/integrations`).flush(ok([]));
    expect(await create).toEqual({
      mapping: null,
      mappingLoaded: true,
      statusCodes: [],
      integrations: [],
      error: null,
    });

    const edit = firstValueFrom(service.loadMappingBundle('first_acquirer'));
    http
      .expectOne(`${environment.apiUrl}/gateways/first_acquirer/status-mapping`)
      .flush(
        { status: false, message: 'Gateway not found', data: null, error: { code: 'GATEWAY_NOT_FOUND', type: 'NOT_FOUND', details: null } },
        { status: 404, statusText: 'Not Found' },
      );
    http.expectOne(`${environment.apiUrl}/status-codes/options`).flush(ok([{ code: 'TXN_SUCCESS', description: 'Paid' }]));
    http.expectOne(`${environment.apiUrl}/gateways/integrations`).flush(ok([]));
    const bundle = await edit;
    expect(bundle.mappingLoaded).toBe(false);
    expect(bundle.statusCodes).toEqual([{ code: 'TXN_SUCCESS', description: 'Paid' }]);
    expect(bundle.error).toBe('Gateway not found');
  });

  it('round-trips API rows through the form and builds the PUT body in row order', async () => {
    const rows = service.mappingRows(MAPPING);
    expect(rows).toEqual([{ code: 'TXN_SUCCESS', aqcode: 'captured', trncode: '', desc: 'Paid' }]);
    const saved = service.toMappingRequest(rows);
    expect(saved).toEqual({
      mappings: [{ acquirerCode: 'captured', transactionCode: '', statusCode: 'TXN_SUCCESS', description: 'Paid' }],
    });
    expect(service.mappingChanged(rows, saved)).toBe(false);
    expect(
      service.mappingChanged([{ code: 'txn_success', aqcode: ' captured ', trncode: '', desc: 'Paid ' }], saved),
    ).toBe(false);
    expect(service.mappingChanged([...rows, { code: null, aqcode: 'x', trncode: '', desc: '' }], saved)).toBe(true);

    const pending = firstValueFrom(service.saveStatusMapping('first_acquirer', saved));
    const request = http.expectOne(`${environment.apiUrl}/gateways/first_acquirer/status-mapping`);
    expect(request.request.method).toBe('PUT');
    expect(request.request.body).toEqual(saved);
    expect(request.request.context.get(SKIP_ERROR_TOAST)).toBe(true);
    request.flush(ok(MAPPING));
    expect((await pending).mappings.length).toBe(1);
  });

  it('puts PUT issues on the right row controls and keeps unknown paths', () => {
    const profile = createAcquirerProfileForm();
    profile.controls.statusMapping.push(createStatusMappingGroup('TXN_SUCCESS', 'captured'));
    profile.controls.statusMapping.push(createStatusMappingGroup('OLD', 'Captured'));
    const issues = service.toMappingIssues([
      { path: 'mappings.1.acquirerCode', message: 'repeats mappings[0]' },
      { path: 'mappings.1.statusCode', message: 'unknown or suspended' },
      { path: 'mappings', message: 'too many rows' },
      { path: 'mappings.0.transactionCode', message: 'too long' },
    ]);
    expect(issues.map((issue) => issue.path)).toEqual([
      'statusMapping.1.aqcode',
      'statusMapping.1.code',
      'mappings',
      // The tab has no transaction code field: the issue goes to the banner.
      'mappings.0.transactionCode',
    ]);
    const unmatched = applyServerIssues(profile, issues);
    expect(unmatched).toEqual([
      { path: 'mappings', message: 'too many rows' },
      { path: 'mappings.0.transactionCode', message: 'too long' },
    ]);
    const row = profile.controls.statusMapping.at(1).controls;
    expect(row.aqcode.errors?.['server']).toBe('repeats mappings[0]');
    expect(row.code.errors?.['server']).toBe('unknown or suspended');
  });

  it('requires both codes and unique acquirer codes on mapping rows', () => {
    const profile = createAcquirerProfileForm();
    const array = profile.controls.statusMapping;
    array.push(createStatusMappingGroup(null, 'captured'));
    expect(array.at(0).controls.code.hasError('required')).toBe(true);
    array.at(0).controls.code.setValue('TXN_SUCCESS');
    array.push(createStatusMappingGroup('TXN_SUCCESS', 'CAPTURED'));
    expect(array.hasError('duplicateAqcode')).toBe(true);
    array.at(1).controls.aqcode.setValue('failed');
    expect(array.valid).toBe(true);
  });

  it('lists active status codes and keeps a used code the API no longer lists', () => {
    expect(
      service.statusCodeSelectOptions(
        [{ code: 'TXN_SUCCESS', description: 'Paid' }],
        ['TXN_SUCCESS', 'OLD_CODE', null, 'OLD_CODE'],
      ),
    ).toEqual([
      { value: 'TXN_SUCCESS', label: 'TXN_SUCCESS - Paid' },
      { value: 'OLD_CODE', label: 'OLD_CODE (not active)' },
    ]);
  });

  it("pre-fills the rows from the acquirer's status codes and keeps rows already mapped", () => {
    const integration = service.integrationFor(INTEGRATIONS, ' FIRST_ACQUIRER ');
    expect(integration?.code).toBe('first_acquirer');
    expect(service.integrationFor(INTEGRATIONS, 'other')).toBeUndefined();
    expect(
      service.statusMappingFor(integration, [
        { code: 'TXN_SUCCESS', aqcode: 'CAPTURED', trncode: 't1', desc: 'Mine' },
        { code: 'TXN_X', aqcode: 'gone', trncode: '', desc: '' },
      ]),
    ).toEqual([
      { code: 'TXN_SUCCESS', aqcode: 'captured', trncode: 't1', desc: 'Mine' },
      { code: '', aqcode: 'failed', trncode: '', desc: 'Failed' },
    ]);
    expect(service.statusMappingFor(undefined)).toEqual([]);
  });

  // ── Services (gateways/:code/services) ──────────────────────────────────

  const SERVICES: GatewayServicesResponse = {
    gatewayCode: 'first_acquirer',
    services: {
      card: { enabled: true },
      upi: { enabled: false },
      netbanking: {
        enabled: true,
        banks: [
          { code: 'BANK_A', name: 'Bank A', selected: true, acquirerCode: '', description: '', active: true },
          { code: 'OLD_BANK', name: 'OLD_BANK', selected: false, acquirerCode: 'OB1', description: 'Old', active: false },
        ],
      },
      wallet: {
        enabled: true,
        wallets: [
          { code: 'WALLET_A', name: 'Wallet A', selected: true, acquirerCode: 'WA', description: '', active: true },
        ],
      },
    },
    updatedAt: null,
  };
  const SWITCHES = { card: true, upi: false, netbanking: true, wallet: true };

  it('loads and saves the services quietly, at the encoded gateway code', async () => {
    const loaded = firstValueFrom(service.loadServices('first_acquirer'));
    const get = http.expectOne(`${environment.apiUrl}/gateways/first_acquirer/services`);
    expect(get.request.method).toBe('GET');
    expect(get.request.context.get(SKIP_ERROR_TOAST)).toBe(true);
    get.flush(ok(SERVICES));
    expect(await loaded).toEqual(SERVICES);
    expect(service.serviceSwitches(SERVICES)).toEqual(SWITCHES);

    const body = { services: { upi: { enabled: true } } };
    const saved = firstValueFrom(service.saveServices('first_acquirer', body));
    const put = http.expectOne(`${environment.apiUrl}/gateways/first_acquirer/services`);
    expect(put.request.method).toBe('PUT');
    expect(put.request.body).toEqual(body);
    expect(put.request.context.get(SKIP_ERROR_TOAST)).toBe(true);
    put.flush(ok(SERVICES));
    expect(await saved).toEqual(SERVICES);
  });

  it('fills one row per bank and wallet and keeps inactive masters marked', () => {
    const form = createAcquirerProfileForm();
    service.fillServiceRows(form, SERVICES);
    const banks = form.controls.banks.getRawValue();
    expect(banks.map((row) => [row.key, row.name, row.active, row.selected, row.mopCode, row.mopDesc])).toEqual([
      ['BANK_A', 'Bank A', true, true, '', ''],
      ['OLD_BANK', 'OLD_BANK', false, false, 'OB1', 'Old'],
    ]);
    expect(form.controls.wallets.getRawValue()[0]).toEqual(
      expect.objectContaining({ key: 'WALLET_A', mopCode: 'WA', selected: true }),
    );
  });

  it('sends only what changed: nothing, a switch, or a whole list in row order', () => {
    const form = createAcquirerProfileForm();
    service.fillServiceRows(form, SERVICES);
    const banks = () => form.controls.banks.getRawValue();
    const wallets = () => form.controls.wallets.getRawValue();
    expect(service.buildServicesUpdate(SWITCHES, banks(), wallets(), SERVICES)).toBeNull();

    expect(service.buildServicesUpdate({ ...SWITCHES, upi: true }, banks(), wallets(), SERVICES)).toEqual({
      services: { upi: { enabled: true } },
    });

    form.controls.banks.at(0).patchValue({ selected: false, mopCode: ' BA01 ' });
    expect(service.buildServicesUpdate({ ...SWITCHES, netbanking: false }, banks(), wallets(), SERVICES)).toEqual({
      services: {
        netbanking: {
          enabled: false,
          banks: [
            { code: 'BANK_A', selected: false, acquirerCode: 'BA01', description: '' },
            { code: 'OLD_BANK', selected: false, acquirerCode: 'OB1', description: 'Old' },
          ],
        },
      },
    });
  });

  it('puts PUT issues on the bank / wallet row controls and keeps the others', () => {
    expect(
      service.toServicesIssues([
        { path: 'services.netbanking.banks.1.acquirerCode', message: 'bad' },
        { path: 'services.wallet.wallets.0.description', message: 'long' },
        { path: 'services.netbanking.banks.2.code', message: 'unknown' },
        { path: 'services', message: 'empty' },
      ]),
    ).toEqual([
      { path: 'banks.1.mopCode', message: 'bad' },
      { path: 'wallets.0.mopDesc', message: 'long' },
      { path: 'services.netbanking.banks.2.code', message: 'unknown' },
      { path: 'services', message: 'empty' },
    ]);
  });

  it('validates acquirer codes and descriptions of bank / wallet rows', () => {
    const group = createMethodGroup('BANK_A', 'Bank A');
    group.controls.mopCode.setValue('AB-1.x_2');
    expect(group.controls.mopCode.valid).toBe(true);
    group.controls.mopCode.setValue('A B');
    expect(group.controls.mopCode.hasError('pattern')).toBe(true);
    group.controls.mopCode.setValue('A'.repeat(41));
    expect(group.controls.mopCode.hasError('maxlength')).toBe(true);
    group.controls.mopDesc.setValue('{x}');
    expect(group.controls.mopDesc.hasError('pattern')).toBe(true);
  });

  it('keeps every saved service of an existing acquirer in the profile body and only overlays the fees', () => {
    const value = service.toForm(GATEWAY);
    const profile = createAcquirerProfileForm();
    service.fillServiceRows(profile, SERVICES);
    profile.controls.banks.at(0).patchValue({ selected: false, mopCode: 'CHANGED' });
    const loaded = {
      services: {
        creditcards: { selected: true, methods: { visa: { name: 'Network', selected: true } } },
        upis: { selected: true, methods: { app: { name: 'App', selected: true } } },
        banks: { selected: true, methods: { BANK_A: { name: 'Bank A', selected: true, mopcode: 'X' } } },
      },
    };
    const body = service.buildProfile(value, profile.getRawValue(), GATEWAY, 'edit', loaded);
    expect(body.services.creditcards).toEqual(
      expect.objectContaining({ selected: true, methods: { visa: { name: 'Network', selected: true } } }),
    );
    expect(body.services.upis?.methods).toEqual({ app: { name: 'App', selected: true } });
    // Banks, wallets and MOP codes belong to PUT gateways/:code/services: kept as loaded.
    expect(body.services.banks?.methods).toEqual({
      BANK_A: { name: 'Bank A', selected: true, mopcode: 'X' },
    });
    expect(body.services.banks).toEqual(
      expect.objectContaining({ percentfees: expect.any(Number), fixedfees: expect.any(Number) }),
    );
    expect(body.services.wallets?.selected).toBeUndefined();
    expect(Object.keys(body.services).sort()).toEqual([
      'banks',
      'creditcards',
      'debitcards',
      'upis',
      'wallets',
    ]);
  });

  it('requires an integration type for creation and sends the selected checkout flow', () => {
    const profile = createAcquirerProfileForm();
    service.fillProfile(profile, null, GATEWAY, 'create');
    expect(profile.controls.integrationType.hasError('required')).toBe(true);

    for (const type of ['seamless', 'non_seamless']) {
      profile.controls.integrationType.setValue(type);
      expect(profile.controls.integrationType.valid).toBe(true);
      const body = service.buildProfile(service.toForm(GATEWAY), profile.getRawValue(), GATEWAY, 'create', null);
      expect(body.type).toBe(type);
    }
  });

  it('includes every selected payment method when creating an acquirer', () => {
    const value = service.toForm(GATEWAY);
    value.services = { card: true, upi: true, netbanking: true, wallet: true };
    const profile = createAcquirerProfileForm();
    const body = service.buildProfile(value, profile.getRawValue(), GATEWAY, 'create', null);
    expect(body.services).toMatchObject({
      creditcards: { selected: true },
      debitcards: { selected: true },
      upis: { selected: true },
      wallets: { selected: true },
      banks: { selected: true },
    });
  });
});
