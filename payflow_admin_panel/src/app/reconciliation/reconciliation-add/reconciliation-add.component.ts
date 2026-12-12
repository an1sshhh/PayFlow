import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfButtonComponent,
  PfCheckboxComponent,
  PfDatePickerComponent,
  PfDrawerComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
} from '../../shared/components';
import { ReconciliationReport } from '../../shared/models/reconciliation.model';
import { ApiService } from '../../shared/services/api.service';
import { ToasterService } from '../../shared/services/toaster.service';
import { applyServerIssues, revealErrors, toIsoDateTime } from '../../shared/utils';
import { RECON_MAX_PERIOD_DAYS, ReconciliationService } from '../reconciliation.service';

const DAY_MS = 24 * 60 * 60 * 1000;

/** `2026-01-31T09:30` in local time (value format of a datetime pf-date-picker). */
function toLocalDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Start before end, at most RECON_MAX_PERIOD_DAYS apart. Errors go on `periodEnd`. */
const periodValidator: ValidatorFn = (group: AbstractControl): ValidationErrors | null => {
  const start = toIsoDateTime(group.get('periodStart')?.value as string | null);
  const end = toIsoDateTime(group.get('periodEnd')?.value as string | null);
  const endControl = group.get('periodEnd');
  if (!start || !end || !endControl) {
    return null;
  }
  const span = new Date(end).getTime() - new Date(start).getTime();
  let error: string | null = null;
  if (span <= 0) {
    error = 'The period must end after it starts';
  } else if (span > RECON_MAX_PERIOD_DAYS * DAY_MS) {
    error = `A run covers at most ${RECON_MAX_PERIOD_DAYS} days`;
  }
  const others = { ...(endControl.errors ?? {}) };
  delete others['period'];
  endControl.setErrors(
    error ? { ...others, period: error } : Object.keys(others).length ? others : null,
  );
  return error ? { period: error } : null;
};

/** Drawer: queue a reconciliation run for some gateways and a period (acquirer sync first by default). */
@Component({
  selector: 'app-reconciliation-add',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCheckboxComponent,
    PfDatePickerComponent,
    PfDrawerComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reconciliation-add.component.html',
  styleUrls: ['./reconciliation-add.component.scss'],
})
export class ReconciliationAddComponent {
  private readonly service = inject(ReconciliationService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly open = model<boolean>(false);
  readonly queued = output<ReconciliationReport>();

  protected readonly maxDays = RECON_MAX_PERIOD_DAYS;
  protected readonly gatewayOptions = this.service.gatewayOptions();
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);

  protected readonly form = this.fb.nonNullable.group(
    {
      gatewayCodes: this.fb.nonNullable.control<(string | number)[]>([]),
      periodStart: ['', [Validators.required]],
      periodEnd: ['', [Validators.required]],
      syncFirst: this.fb.nonNullable.control(true),
    },
    { validators: [periodValidator] },
  );

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => this.resetForm());
      }
    });
  }

  /** Quick ranges ending now. */
  protected setRange(hours: number): void {
    const end = new Date();
    this.form.patchValue({
      periodStart: toLocalDateTimeValue(new Date(end.getTime() - hours * 60 * 60 * 1000)),
      periodEnd: toLocalDateTimeValue(end),
    });
  }

  protected submit(): void {
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .run(
        {
          ...(value.gatewayCodes.length ? { gatewayCodes: value.gatewayCodes.map(String) } : {}),
          periodStart: toIsoDateTime(value.periodStart),
          periodEnd: toIsoDateTime(value.periodEnd),
          syncFirst: value.syncFirst,
        },
        { skipErrorToast: true },
      )
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message);
          this.open.set(false);
          this.queued.emit(response.data);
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

  private resetForm(): void {
    this.formError.set(null);
    this.form.reset({ gatewayCodes: [], periodStart: '', periodEnd: '', syncFirst: true });
    this.setRange(24);
  }
}
