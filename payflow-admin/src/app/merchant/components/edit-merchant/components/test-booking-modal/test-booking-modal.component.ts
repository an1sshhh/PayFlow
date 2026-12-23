import { Component, effect, inject, input, model, signal, untracked } from '@angular/core';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { finalize } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfModalComponent,
  PfSpinnerComponent,
  PfTextAreaComponent,
} from '../../../../../shared/components';
import { Merchant } from '../../../../../shared/models';
import { ToasterService, UserService } from '../../../../../shared/services';
import { MerchantConfigService } from '../../../../merchant-config.service';
import { asRecord, parseJsonObject, plannedError, readString } from '../../../../merchant.utils';

/** Fields a test payment intent must carry (as checked by the reference panel). */
export const TEST_BOOKING_REQUIRED_FIELDS: readonly string[] = [
  'curr_code',
  'amount',
  'merchant_order_token',
  'customer_email',
  'customer_mobile',
  'customer_first_name',
  'customer_last_name',
  'success_url',
  'fail_url',
  'pg_cancel_url',
  'api_key',
];

/** Error of the request body text, or null when it can be sent. */
export function testBookingError(text: string): string | null {
  const body = text.trim() ? parseJsonObject(text) : null;
  if (!body) {
    return 'Invalid JSON format. Please check your syntax.';
  }
  const missing = TEST_BOOKING_REQUIRED_FIELDS.filter((field) => {
    const value = body[field];
    return value === undefined || value === null || value === '' || value === 0;
  });
  return missing.length ? `Missing required fields: ${missing.join(', ')}` : null;
}

/**
 * ACQUIRERS > Test Booking: edits the default payment intent of the merchant and opens the
 * payment link it returns (planned: `merchant/test/booking/default-payload/:id`,
 * `merchant/test/booking/:id`). Until those exist, the dialog offers the panel's own
 * Create Payment page.
 */
@Component({
  selector: 'app-test-booking-modal',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfModalComponent,
    PfSpinnerComponent,
    PfTextAreaComponent,
  ],
  templateUrl: './test-booking-modal.component.html',
  styleUrls: ['./test-booking-modal.component.scss'],
})
export class TestBookingModalComponent {
  private readonly config = inject(MerchantConfigService);
  private readonly toaster = inject(ToasterService);
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);

  readonly merchant = input.required<Merchant>();
  readonly open = model<boolean>(false);

  protected readonly loadingPayload = signal(false);
  protected readonly submitting = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly jsonError = signal('');
  protected readonly body = new FormControl('', { nonNullable: true, validators: [Validators.required] });

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => this.resetToDefault());
      }
    });
  }

  protected resetToDefault(): void {
    this.jsonError.set('');
    this.loadingPayload.set(true);
    this.config
      .getRaw<unknown>(
        MerchantConfigService.byId('merchant/test/booking/default-payload', this.merchant().id),
      )
      .pipe(finalize(() => this.loadingPayload.set(false)))
      .subscribe({
        next: (response) => {
          this.apiPending.set(false);
          this.body.setValue(JSON.stringify(asRecord(response.data), null, 2));
        },
        error: (error: unknown) => plannedError(error, this.apiPending, this.toaster),
      });
  }

  protected onBodyChange(): void {
    this.jsonError.set('');
  }

  protected submit(): void {
    const error = testBookingError(this.body.value);
    if (error) {
      this.jsonError.set(error);
      this.toaster.error(error);
      return;
    }
    const body = parseJsonObject(this.body.value) ?? {};
    this.submitting.set(true);
    this.config
      .post<unknown>(MerchantConfigService.byId('merchant/test/booking', this.merchant().id), body)
      .pipe(finalize(() => this.submitting.set(false)))
      .subscribe({
        next: (response) => {
          this.apiPending.set(false);
          // The link may come wrapped in `data` or at the top level of the response.
          const link =
            readString(asRecord(response.data), 'ref_link') ||
            readString(asRecord(response), 'ref_link');
          if (!/^https?:\/\//i.test(link)) {
            this.toaster.error(response.message || 'Unexpected response format from payment API');
            return;
          }
          this.toaster.success('Payment link generated successfully.');
          window.open(link, '_blank', 'noopener,noreferrer');
          this.open.set(false);
        },
        error: (err: unknown) =>
          plannedError(err, this.apiPending, this.toaster, 'Failed to create payment intent'),
      });
  }

  /** The panel's own Create Payment page, working as this merchant. */
  protected openCreatePayment(): void {
    this.userService.selectMerchant(this.merchant().id);
    this.open.set(false);
    void this.router.navigate(['/transactions', 'new']);
  }
}
