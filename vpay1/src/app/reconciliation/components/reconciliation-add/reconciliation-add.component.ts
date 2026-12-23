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
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfDatePickerComponent,
  PfModalComponent,
  PfMultiSelectComponent,
  PfNotificationBannerComponent,
} from '../../../shared/components';
import { SelectOption } from '../../../shared/models/common.model';
import {
  ReconciliationReport,
  SyncGatewayTransactionsResult,
} from '../../../shared/models/reconciliation.model';
import { DatePipe } from '../../../shared/pipes';
import { ApiService } from '../../../shared/services/api.service';
import { ToasterService } from '../../../shared/services/toaster.service';
import { applyServerIssues, istTodayValue } from '../../../shared/utils';
import { RECON_MAX_PERIOD_DAYS, ReconciliationService } from '../../reconciliation.service';

/**
 * 'Run Reconciliation' modal (the reference panel's 'Add New'): queue a run for some acquirers
 * and a period, with the acquirer sync first by default. 'Sync now' pulls the acquirers' transactions of the
 * period on their own.
 */
@Component({
  selector: 'app-reconciliation-add',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCheckboxComponent,
    PfDatePickerComponent,
    PfModalComponent,
    PfMultiSelectComponent,
    PfNotificationBannerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reconciliation-add.component.html',
  styleUrls: ['./reconciliation-add.component.scss'],
})
export class ReconciliationAddComponent {
  protected readonly service = inject(ReconciliationService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly open = model<boolean>(false);
  readonly acquirers = input<SelectOption[]>([]);
  readonly queued = output<ReconciliationReport>();

  protected readonly maxDays = RECON_MAX_PERIOD_DAYS;
  protected readonly today = istTodayValue();
  protected readonly saving = signal(false);
  protected readonly syncing = signal(false);
  protected readonly busy = computed(() => this.saving() || this.syncing());
  protected readonly formError = signal<string | null>(null);
  protected readonly syncResult = signal<SyncGatewayTransactionsResult | null>(null);

  protected readonly form = this.fb.nonNullable.group({
    from: [this.today],
    to: [this.today],
    gatewayCodes: this.fb.nonNullable.control<(string | number)[]>([]),
    syncFirst: this.fb.nonNullable.control(true),
  });

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => this.resetForm());
      }
    });
  }

  protected close(): void {
    if (!this.busy()) {
      this.open.set(false);
    }
  }

  protected submit(): void {
    if (this.busy()) {
      return;
    }
    const value = this.form.getRawValue();
    const body = this.periodBody();
    if (!body) {
      return;
    }
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .run({ ...body, syncFirst: value.syncFirst }, { skipErrorToast: true })
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success('Reconciliation started', { detail: response.message });
          this.open.set(false);
          this.queued.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          if (apiError.code === 'RECONCILIATION_IN_PROGRESS') {
            this.toaster.warning(apiError.message);
            return;
          }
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

  /** Pulls the acquirers' transactions of the period into the acquirer side, without a run. */
  protected syncNow(): void {
    const body = this.periodBody();
    if (!body) {
      return;
    }
    this.syncing.set(true);
    this.formError.set(null);
    this.syncResult.set(null);
    this.service
      .syncTransactions(body, { skipErrorToast: true })
      .pipe(finalize(() => this.syncing.set(false)))
      .subscribe({
        next: (response) => {
          this.syncResult.set(response.data);
          this.toaster.success(response.message || 'Acquirer transactions synchronized');
        },
        error: (error: unknown) => this.formError.set(ApiService.toApiError(error).message),
      });
  }

  /** Validated period and acquirers of the form, or null (the message is shown). */
  private periodBody(): ReturnType<ReconciliationService['periodRequest']> {
    const value = this.form.getRawValue();
    const message = this.service.validatePeriod(value.from, value.to);
    if (message) {
      this.formError.set(message);
      return null;
    }
    return this.service.periodRequest(value.from, value.to, value.gatewayCodes.map(String));
  }

  private resetForm(): void {
    this.formError.set(null);
    this.syncResult.set(null);
    this.form.reset({ from: this.today, to: this.today, gatewayCodes: [], syncFirst: true });
  }
}
