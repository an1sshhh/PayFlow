import { provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { environment } from '../../../../../../environments/environment';
import { Merchant } from '../../../../../shared/models';
import { BasicMerchantComponent } from './basic-merchant.component';

const SECRET = 'pf_sk_abcDEF0123456789abcDEF0123456789zz';
const MASK = '•'.repeat(24);

const MERCHANT: Merchant = {
  id: 'mer_1',
  name: 'Acme Stores',
  slug: 'acme-stores',
  legalName: null,
  website: null,
  businessType: null,
  contactEmail: 'ops@acme.test',
  status: 'ACTIVE',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const credentialsUrl = (id: string): string => `${environment.apiUrl}/merchants/${id}/credentials`;
const revealUrl = (id: string): string => `${credentialsUrl(id)}/reveal`;

describe('BasicMerchantComponent credentials', () => {
  let fixture: ComponentFixture<BasicMerchantComponent>;
  let http: HttpTestingController;

  const element = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const strip = (): string => element().querySelector('.key-details')?.textContent ?? '';
  const eye = (): HTMLButtonElement | null =>
    element().querySelector<HTMLButtonElement>('.key-details button');
  const click = (): void => {
    eye()?.click();
    fixture.detectChanges();
  };

  function flushCredentials(id: string, secretAvailable: boolean): void {
    http.expectOne(credentialsUrl(id)).flush({
      status: true,
      message: 'ok',
      data: { mid: id, secretAvailable, createdAt: MERCHANT.createdAt, lastUsedAt: null },
      error: null,
    });
    fixture.detectChanges();
  }

  function flushReveal(id: string, secret = SECRET): void {
    http
      .expectOne(revealUrl(id))
      .flush({ status: true, message: 'ok', data: { secret }, error: null });
    fixture.detectChanges();
  }

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [BasicMerchantComponent],
      providers: [
        provideRouter([]),
        provideHttpClient(withInterceptorsFromDi()),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(BasicMerchantComponent);
    fixture.componentRef.setInput('merchant', MERCHANT);
    fixture.detectChanges();
    // The merchant document of the second part (planned endpoint).
    http
      .match((request) => !request.url.includes('/merchants/'))
      .forEach((pending) => pending.flush({ status: true, message: 'ok', data: null, error: null }));
  });

  afterEach(() => http.verify());

  it('masks the secret, requests nothing before the click and offers no copy or regenerate', () => {
    flushCredentials('mer_1', true);
    http.expectNone(revealUrl('mer_1'));
    expect(strip()).toContain('mer_1');
    expect(strip()).toContain(MASK);
    expect(strip()).toContain('Last used never');
    expect(eye()?.getAttribute('aria-label')).toBe('Show secret');
    expect(eye()?.getAttribute('aria-pressed')).toBe('false');
    expect(element().querySelectorAll('.key-details button')).toHaveLength(1);
    expect(element().querySelector('pf-copy-button')).toBeNull();
    expect(element().textContent).not.toContain('Regenerate');
  });

  it('shows the secret on click, hides it on the next one and requests it again after that', () => {
    flushCredentials('mer_1', true);
    click();
    expect(eye()?.disabled).toBe(true);
    const request = http.expectOne(revealUrl('mer_1'));
    expect(request.request.method).toBe('POST');
    request.flush({ status: true, message: 'ok', data: { secret: SECRET }, error: null });
    fixture.detectChanges();
    expect(strip()).toContain(SECRET);
    expect(strip()).not.toContain(MASK);
    expect(eye()?.getAttribute('aria-label')).toBe('Hide secret');
    expect(eye()?.getAttribute('aria-pressed')).toBe('true');

    click();
    expect(strip()).not.toContain(SECRET);
    expect(strip()).toContain(MASK);
    const secret = (fixture.componentInstance as unknown as { secret: () => string | null }).secret;
    expect(secret()).toBeNull();

    click();
    flushReveal('mer_1');
    expect(strip()).toContain(SECRET);
  });

  it('stays masked when the secret cannot be read', () => {
    flushCredentials('mer_1', true);
    click();
    http.expectOne(revealUrl('mer_1')).flush(
      {
        status: false,
        message: 'Not available',
        data: null,
        error: { code: 'MERCHANT_SECRET_UNAVAILABLE', type: 'NOT_FOUND', details: null },
      },
      { status: 404, statusText: 'Not Found' },
    );
    fixture.detectChanges();
    expect(strip()).toContain(MASK);
    expect(eye()?.disabled).toBe(false);
  });

  it('explains a secret that is not available yet, without an eye button', () => {
    flushCredentials('mer_1', false);
    expect(strip().replace(/\s+/g, ' ')).toContain(
      'Not available yet. It can be shown after this merchant next calls the API with it.',
    );
    expect(strip()).toContain('Last used never');
    expect(strip()).not.toContain(MASK);
    expect(eye()).toBeNull();
  });

  it('says "Not available" when the credentials cannot be loaded', () => {
    http
      .expectOne(credentialsUrl('mer_1'))
      .flush(
        { status: false, message: 'Error', data: null, error: null },
        { status: 500, statusText: 'Error' },
      );
    fixture.detectChanges();
    expect(strip()).toContain('Not available');
    expect(eye()).toBeNull();
  });

  it('drops the secret and loads the new credentials when the merchant changes', () => {
    flushCredentials('mer_1', true);
    click();
    flushReveal('mer_1');
    fixture.componentRef.setInput('merchant', { ...MERCHANT, id: 'mer_2' });
    fixture.detectChanges();
    expect(strip()).not.toContain(SECRET);
    flushCredentials('mer_2', true);
    expect(strip()).toContain(MASK);
  });

  it('ignores a late answer for the previous merchant or after leaving the tab', () => {
    flushCredentials('mer_1', true);
    click();
    const late = http.expectOne(revealUrl('mer_1'));
    fixture.componentRef.setInput('merchant', { ...MERCHANT, id: 'mer_2' });
    fixture.detectChanges();
    expect(late.cancelled).toBe(true);
    flushCredentials('mer_2', true);
    expect(strip()).toContain(MASK);
    expect(eye()?.disabled).toBe(false);

    click();
    const pending = http.expectOne(revealUrl('mer_2'));
    fixture.destroy();
    expect(pending.cancelled).toBe(true);
  });
});
