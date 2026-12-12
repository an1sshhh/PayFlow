import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfDatePickerComponent,
  PfDrawerComponent,
  PfListViewComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
} from '../../shared/components';
import { CURRENCY_OPTIONS, Currency, DEFAULT_CURRENCY } from '../../shared/models/common.model';
import { PendingSettlement, Settlement } from '../../shared/models/settlement.model';
import { ApiService } from '../../shared/services/api.service';
import { ToasterService } from '../../shared/services/toaster.service';
import { applyServerIssues, revealErrors, toIsoDateTime } from '../../shared/utils';
import { SettlementsService } from '../settlements.service';

/** Drawer: settle one gateway and currency up to a point in time. */
@Component({
  selector: 'app-settlement-generate',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfDatePickerComponent,
    PfDrawerComponent,
    PfListViewComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settlement-generate.component.html',
  styleUrls: ['./settlement-generate.component.scss'],
})
export class SettlementGenerateComponent {
  private readonly service = inject(SettlementsService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly open = model<boolean>(false);
  /** Gateway preselected when the drawer opens (from a "ready to settle" card). */
  readonly gatewayCode = input<string | null>(null);
  readonly currency = input<Currency>(DEFAULT_CURRENCY);
  readonly generated = output<Settlement>();

  protected readonly gatewayOptions = this.service.gatewayOptions();
  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly pendingLoading = signal(false);
  protected readonly pendingRows = signal<PendingSettlement[]>([]);

  protected readonly form = this.fb.group({
    gatewayCode: this.fb.control<string | number | boolean | null>(null, [Validators.required]),
    currency: this.fb.control<string | number | boolean | null>(DEFAULT_CURRENCY, [
      Validators.required,
    ]),
    periodEnd: this.fb.nonNullable.control(''),
  });

  protected readonly formValue = toSignal(this.form.valueChanges, {
    initialValue: this.form.getRawValue(),
  });

  /** What a generation would settle now for the chosen gateway (ignores a custom period end). */
  protected readonly preview = computed(() => {
    const gateway = this.formValue().gatewayCode;
    return this.pendingRows().find((row) => row.gatewayCode === gateway) ?? null;
  });
  protected readonly previewItems = computed(() => {
    const preview = this.preview();
    return preview ? this.service.pendingItems(preview) : [];
  });

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => {
          this.formError.set(null);
          this.form.reset({
            gatewayCode: this.gatewayCode(),
            currency: this.currency(),
            periodEnd: '',
          });
          this.loadPending(this.currency());
        });
      }
    });
  }

  protected onCurrency(value: string | number | boolean | null): void {
    if (typeof value === 'string' && value) {
      this.loadPending(value as Currency);
    }
  }

  protected submit(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const periodEnd = toIsoDateTime(value.periodEnd);
    if (periodEnd && new Date(periodEnd).getTime() > Date.now()) {
      this.form.controls.periodEnd.setErrors({ server: 'The period cannot end in the future' });
      this.form.controls.periodEnd.markAsTouched();
      return;
    }
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .generate(
        {
          gatewayCode: String(value.gatewayCode),
          currency: String(value.currency) as Currency,
          ...(periodEnd ? { periodEnd } : {}),
        },
        { skipErrorToast: true },
      )
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message, { detail: response.data.reference });
          this.open.set(false);
          this.generated.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.form, apiError.issues);
          if (!apiError.isValidation || unmatched.length) {
            this.formError.set(
              apiError.status >= 500 && apiError.requestId
                ? `${apiError.message} (request ${apiError.requestId})`
                : apiError.message,
            );
          }
        },
      });
  }

  private loadPending(currency: Currency): void {
    this.pendingLoading.set(true);
    this.service
      .pending(currency, { skipErrorToast: true })
      .pipe(finalize(() => this.pendingLoading.set(false)))
      .subscribe({
        next: (rows) => this.pendingRows.set(rows),
        error: () => this.pendingRows.set([]),
      });
  }
}
