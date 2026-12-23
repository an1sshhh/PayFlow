import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { WebhookEndpoint } from '../../../shared/models';
import { WebhookFormComponent } from './webhook-form.component';

const ENDPOINT = {
  id: 'whe_1',
  merchantId: 'mer_1',
  url: 'https://example.com/webhook',
  events: ['payment.captured'],
  description: 'Orders',
  status: 'ENABLED',
  secretLast4: '9f2c',
  lastDeliveryAt: null,
  consecutiveFailures: 0,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as unknown as WebhookEndpoint;

describe('WebhookFormComponent', () => {
  let fixture: ComponentFixture<WebhookFormComponent>;

  const title = (): string =>
    (document.querySelector('.pf-modal__title')?.textContent ?? '').trim();
  const buttonLabels = (): string[] =>
    Array.from(document.querySelectorAll('.pf-modal__footer button')).map((button) =>
      (button.textContent ?? '').trim(),
    );
  const urlInput = (): HTMLInputElement | null =>
    document.querySelector('.pf-modal input[type="url"]');

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [WebhookFormComponent],
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
    });
    fixture = TestBed.createComponent(WebhookFormComponent);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
  });

  afterEach(() => {
    fixture.destroy();
  });

  it("opens as 'Add webhook' with Save and Cancel", () => {
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    expect(title()).toBe('Add webhook');
    expect(buttonLabels()).toEqual(['Cancel', 'Save']);
    expect(urlInput()?.value).toBe('');
  });

  it("opens an endpoint as 'Edit webhook' with its values", () => {
    fixture.componentRef.setInput('endpoint', ENDPOINT);
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    expect(title()).toBe('Edit webhook');
    expect(urlInput()?.value).toBe('https://example.com/webhook');
    expect(urlInput()?.disabled).toBe(false);
  });

  it("is read-only 'View webhook' without Edit access", () => {
    fixture.componentRef.setInput('endpoint', ENDPOINT);
    fixture.componentRef.setInput('readOnly', true);
    fixture.componentRef.setInput('open', true);
    fixture.detectChanges();
    expect(title()).toBe('View webhook');
    expect(buttonLabels()).toEqual(['Cancel']);
    expect(urlInput()?.disabled).toBe(true);
  });
});
