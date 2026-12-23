import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup } from '@angular/forms';
import { provideRouter } from '@angular/router';

import { environment } from '../../environments/environment';
import { RoutingRule } from '../shared/models';
import { RoutingRulesComponent } from './routing-rules.component';

const RULE: RoutingRule = {
  id: 'rule_1',
  merchantId: null,
  name: 'Cards away from acquirer two',
  description: null,
  enabled: true,
  priority: 10,
  conditions: {
    amountMin: null,
    amountMax: null,
    methods: ['card'],
    currencies: [],
    cardNetworks: [],
  },
  strategy: 'PRIORITY',
  preferredGateways: ['acquirer_three'],
  forcedGateways: [],
  blockedGateways: ['acquirer_two'],
  matchCount: 0,
  lastMatchedAt: null,
  createdBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const ok = (data: unknown, totalPages = 1): object => ({
  status: true,
  message: 'OK',
  data,
  error: null,
  pagination: { currentPage: 1, limit: 100, totalPages, totalItems: 1 },
});

describe('RoutingRulesComponent', () => {
  let fixture: ComponentFixture<RoutingRulesComponent>;
  let http: HttpTestingController;
  const text = (): string => (fixture.nativeElement as HTMLElement).textContent ?? '';

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [RoutingRulesComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(RoutingRulesComponent);
    fixture.detectChanges();
  });

  afterEach(() => http.verify());

  /** Answers every pending request: the rule list gets `[RULE]`, anything else an empty list. */
  function flushAll(): string[] {
    const requests = http.match(() => true);
    for (const request of requests) {
      request.flush(ok(request.request.url.endsWith('/routing/rules') ? [RULE] : []));
    }
    fixture.detectChanges();
    return requests.map((request) => request.request.urlWithParams);
  }

  it('loads the rules without a strategy filter and never asks for strategies', () => {
    const urls = flushAll();
    expect(urls.some((url) => url.startsWith(`${environment.apiUrl}/routing/rules?`))).toBe(true);
    expect(urls.some((url) => url.includes('routing/strategies'))).toBe(false);
    expect(urls.some((url) => url.includes('strategy='))).toBe(false);
    const filters = fixture.componentInstance['filters'] as FormGroup;
    expect(Object.keys(filters.controls)).toEqual(['scope', 'status']);
  });

  it('explains manual routing and shows the acquirers instead of a strategy', () => {
    flushAll();
    expect(text()).toContain(
      "When no rule matches, the merchant's acquirer priority (Merchant management > Acquirers) decides the order.",
    );
    expect(text()).toContain('Rules force, prefer or block acquirers.');
    expect(text()).not.toContain('STRATEGY');
    expect(text()).toContain('Acquirer three');
    expect(text()).toContain('Acquirer two');
  });
});
