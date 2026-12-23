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
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import { SelectOption } from '../../../shared/models/common.model';
import { Discrepancy, DiscrepancyStatus } from '../../../shared/models/reconciliation.model';
import { ApiService } from '../../../shared/services/api.service';
import { ToasterService } from '../../../shared/services/toaster.service';
import { applyServerIssues, humanize, revealErrors } from '../../../shared/utils';
import { DiscrepancyComparisonRow, ReconciliationService } from '../../reconciliation.service';

const STATUS_HINTS: Record<DiscrepancyStatus, string> = {
  RESOLVED: 'The difference was explained or corrected.',
  IGNORED: 'The difference is expected and needs no action.',
  OPEN: 'Reopen it for another look.',
};

/** 'Update discrepancy' modal: resolve, ignore or reopen a discrepancy with a note. */
@Component({
  selector: 'app-discrepancy-resolve',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfBadgeComponent,
    PfButtonComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfTextAreaComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './discrepancy-resolve.component.html',
  styleUrls: ['./discrepancy-resolve.component.scss'],
})
export class DiscrepancyResolveComponent {
  private readonly service = inject(ReconciliationService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  readonly open = model<boolean>(false);
  readonly discrepancy = input<Discrepancy | null>(null);
  /** Status preselected when the modal opens. */
  readonly initialStatus = input<DiscrepancyStatus | null>(null);
  readonly updated = output<Discrepancy>();

  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);

  protected readonly form = this.fb.nonNullable.group({
    status: this.fb.control<string | number | boolean | null>(null, [Validators.required]),
    resolutionNote: ['', [Validators.maxLength(500)]],
  });

  protected readonly statusOptions = computed<SelectOption[]>(() => {
    const discrepancy = this.discrepancy();
    if (!discrepancy) {
      return [];
    }
    return this.service.nextStatuses(discrepancy.status).map((status) => ({
      value: status,
      label: humanize(status),
      description: STATUS_HINTS[status],
    }));
  });
  protected readonly comparison = computed<DiscrepancyComparisonRow[]>(() => {
    const discrepancy = this.discrepancy();
    return discrepancy ? this.service.comparison(discrepancy) : [];
  });
  protected readonly typeLabel = computed(() => {
    const discrepancy = this.discrepancy();
    return discrepancy ? this.service.typeLabel(discrepancy.type) : '';
  });

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => {
          const discrepancy = this.discrepancy();
          const allowed = discrepancy ? this.service.nextStatuses(discrepancy.status) : [];
          const preferred = this.initialStatus();
          this.formError.set(null);
          this.form.reset({
            status: preferred && allowed.includes(preferred) ? preferred : (allowed[0] ?? null),
            resolutionNote: discrepancy?.resolutionNote ?? '',
          });
        });
      }
    });
  }

  protected submit(): void {
    const discrepancy = this.discrepancy();
    if (!discrepancy || this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const note = value.resolutionNote.trim();
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .updateDiscrepancy(
        discrepancy.id,
        {
          status: String(value.status) as DiscrepancyStatus,
          ...(note ? { resolutionNote: note } : {}),
        },
        { skipErrorToast: true },
      )
      .pipe(finalize(() => this.saving.set(false)))
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message);
          this.open.set(false);
          this.updated.emit(response.data);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.form, apiError.issues);
          if (!apiError.isValidation || unmatched.length) {
            this.formError.set(apiError.message);
          }
        },
      });
  }
}
