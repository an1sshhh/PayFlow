import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../environments/environment';
import { Gateway, GatewayServicesResponse } from '../../../shared/models';
import { AcquirerForm } from './acquirer-form';
import { AcquirerProfileForm } from './acquirer-profile-form';
import { EditAcquirerComponent } from './edit-acquirer.component';

const API = environment.apiUrl;
const CODE = 'first_acquirer';
const PATCH_URL = `${API}/gateways/${CODE}`;
const SERVICES_URL = `${API}/gateways/${CODE}/services`;

const GATEWAY: Gateway = {
  id: 'gw_1',
  code: CODE,
  name: 'First',
  description: '',
  enabled: true,
  priority: 2,
  supportedMethods: ['card', 'wallet'],
  supportedCurrencies: ['INR'],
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

/** The services as the API answers them for GATEWAY (card and wallet on). */
const SERVICES: GatewayServicesResponse = {
  gatewayCode: CODE,
  services: {
    card: { enabled: true },
    upi: { enabled: false },
    netbanking: {
      enabled: false,
      banks: [
        {
          code: 'BANK_A',
          name: 'Bank A',
          selected: true,
          acquirerCode: '',
          description: '',
          active: true,
        },
      ],
    },
    wallet: {
      enabled: true,
      wallets: [
        {
          code: 'WALLET_A',
          name: 'Wallet A',
          selected: true,
          acquirerCode: 'WA',
          description: '',
          active: true,
        },
      ],
    },
  },
  updatedAt: null,
};

const ok = (data: unknown) => ({ status: true, message: 'OK', data, error: null });

function fail(request: TestRequest, status: number, code: string, details: unknown = null): void {
  request.flush(
    {
      status: false,
      message: `${code} message`,
      data: null,
      error: { code, type: 'ERROR', details },
    },
    { status, statusText: 'Error' },
  );
}

interface EditAcquirerInternals {
  form: AcquirerForm;
  profile: AcquirerProfileForm;
  servicesError: () => string | null;
  save: () => void;
}

describe('EditAcquirerComponent (services load and save)', () => {
  let fixture: ComponentFixture<EditAcquirerComponent>;
  let http: HttpTestingController;
  let saved: Gateway[];
  let changed: Gateway[];

  const component = (): EditAcquirerInternals =>
    fixture.componentInstance as unknown as EditAcquirerInternals;

  /** Answers the reads that are not under test: planned profile (not served), mapping bundle. */
  function flushSideReads(): void {
    // match() takes the requests off the queue: leave the services and the PATCH to the tests.
    const side = http.match((req) => req.url !== SERVICES_URL && req.url !== PATCH_URL);
    for (const request of side) {
      const url = request.request.url;
      if (url.endsWith('/status-mapping')) {
        request.flush(ok({ gatewayCode: CODE, mappings: [], updatedAt: null }));
      } else if (url.endsWith('/status-codes/options') || url.endsWith('/gateways/integrations')) {
        request.flush(ok([]));
      } else {
        fail(request, 404, 'ROUTE_NOT_FOUND');
      }
    }
  }

  function create(): TestRequest {
    TestBed.configureTestingModule({
      imports: [EditAcquirerComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(EditAcquirerComponent);
    fixture.componentRef.setInput('gateway', GATEWAY);
    fixture.componentRef.setInput('canWrite', true);
    saved = [];
    changed = [];
    fixture.componentInstance.saved.subscribe((gateway) => saved.push(gateway));
    fixture.componentInstance.changed.subscribe((gateway) => changed.push(gateway));
    fixture.detectChanges();
    flushSideReads();
    return http.expectOne((req) => req.method === 'GET' && req.url === SERVICES_URL);
  }

  /** Save: answers the PATCH and returns the services PUT (or null when none is sent). */
  function saveAndPatch(): TestRequest | null {
    component().save();
    const patch = http.expectOne((req) => req.method === 'PATCH' && req.url === PATCH_URL);
    patch.flush(ok(GATEWAY));
    flushSideReads();
    const puts = http.match((req) => req.method === 'PUT' && req.url === SERVICES_URL);
    expect(puts.length).toBeLessThanOrEqual(1);
    return puts[0] ?? null;
  }

  const switches = () => component().form.controls.services;
  const banks = () => component().profile.controls.banks;

  afterEach(() => {
    http.verify();
    vi.restoreAllMocks();
    document.body.querySelectorAll('pf-modal').forEach((element) => element.remove());
  });

  it('fills pristine switches from the services and unlocks the rows once read', () => {
    const get = create();
    get.flush(ok({ ...SERVICES, services: { ...SERVICES.services, upi: { enabled: true } } }));
    fixture.detectChanges();
    expect(switches().getRawValue()).toEqual({
      card: true,
      upi: true,
      netbanking: false,
      wallet: true,
    });
    expect(switches().pristine).toBe(true);
    expect(banks().length).toBe(1);
    expect(banks().at(0).enabled).toBe(true);
  });

  it('keeps switches the user already changed while the services load', () => {
    const get = create();
    switches().controls.card.setValue(false);
    switches().markAsDirty();
    get.flush(ok({ ...SERVICES, services: { ...SERVICES.services, upi: { enabled: true } } }));
    fixture.detectChanges();
    expect(switches().controls.card.value).toBe(false);
    expect(switches().controls.upi.value).toBe(false);
  });

  it('services not read: the rows stay locked, the error shows, and a save sends no PUT', () => {
    const get = create();
    fail(get, 500, 'INTERNAL');
    fixture.detectChanges();
    expect(component().servicesError()).toBeTruthy();
    expect(banks().controls.every((group) => group.disabled)).toBe(true);
    expect(saveAndPatch()).toBeNull();
    expect(saved).toHaveLength(1);
  });

  it('saves PATCH first, then a PUT with only the changed parts', () => {
    create().flush(ok(SERVICES));
    fixture.detectChanges();
    banks().at(0).controls.mopCode.setValue('BNKA');
    const put = saveAndPatch();
    expect(put).not.toBeNull();
    expect(put!.request.body).toEqual({
      services: {
        netbanking: {
          banks: [{ code: 'BANK_A', selected: true, acquirerCode: 'BNKA', description: '' }],
        },
      },
    });
    put!.flush(ok(SERVICES));
    expect(saved).toHaveLength(1);
  });

  it('a refused PUT keeps the PATCH, puts the issue on the MOP row and keeps the modal open', () => {
    create().flush(ok(SERVICES));
    fixture.detectChanges();
    banks().at(0).controls.mopCode.setValue('BNKA');
    const put = saveAndPatch();
    fail(put!, 400, 'VALIDATION_ERROR', {
      issues: [{ path: 'services.netbanking.banks.0.acquirerCode', message: 'Refused code' }],
    });
    fixture.detectChanges();
    expect(banks().at(0).controls.mopCode.errors).toBeTruthy();
    expect(saved).toHaveLength(0);
    expect(changed).toHaveLength(1);
  });

  it('an invalid MOP code blocks the save before any request', () => {
    create().flush(ok(SERVICES));
    fixture.detectChanges();
    banks().at(0).controls.mopCode.setValue('not valid!');
    component().save();
    http.expectNone((req) => req.method === 'PATCH' || req.method === 'PUT');
    expect(saved).toHaveLength(0);
  });
});
