import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  model,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormArray, FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Subscription, finalize, map, startWith } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfEmptyStateComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSpinnerComponent,
} from '../../../../shared/components';
import { ToasterService } from '../../../../shared/services/toaster.service';
import {
  apiErrorMessage,
  isApiPending,
  percentValidator,
  revealErrors,
} from '../../../../shared/utils';
import { ProrationShare, ProrationSubShare } from '../../profit-and-loss.models';
import { ProfitAndLossService } from '../../profit-and-loss.service';

type SubShareForm = FormGroup<{
  subShareName: FormControl<string>;
  subProfit: FormControl<number | null>;
}>;

type ShareForm = FormGroup<{
  shareName: FormControl<string>;
  profit: FormControl<number | null>;
  subShares: FormArray<SubShareForm>;
}>;

/**
 * 'Set Proration' of Reports > Profit and Loss: how the profit is shared out. Each share has a
 * name and a percentage, and can be split again into sub-shares ('Add Sub'). Planned endpoint.
 */
@Component({
  selector: 'app-profit-and-loss-summary',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfEmptyStateComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSpinnerComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profit-and-loss-summary.component.html',
  styleUrls: ['./profit-and-loss-summary.component.scss'],
})
export class ProfitAndLossSummaryComponent {
  private readonly service = inject(ProfitAndLossService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly open = model(false);
  /** 'Edit' access of the page: Save is hidden without it. */
  readonly canEdit = input<boolean>(false);

  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  private readonly prorationId = signal<string | null>(null);
  private request: Subscription | null = null;

  protected readonly form = new FormGroup({
    shares: new FormArray<ShareForm>([]),
  });

  private readonly total = toSignal(
    this.form.valueChanges.pipe(
      startWith(null),
      map(() => this.service.prorationTotal(this.form.controls.shares.getRawValue())),
    ),
    { initialValue: 0 },
  );
  protected readonly overAllocated = computed(() => this.total() > 100);
  protected readonly totalLabel = computed(() => `${Number(this.total().toFixed(2))}%`);

  constructor() {
    // Every opening reads the saved proration again.
    effect(() => {
      if (this.open()) {
        untracked(() => this.load());
      }
    });
    this.destroyRef.onDestroy(() => this.request?.unsubscribe());
  }

  protected get shares(): FormArray<ShareForm> {
    return this.form.controls.shares;
  }

  protected subShares(index: number): FormArray<SubShareForm> {
    return this.shares.at(index).controls.subShares;
  }

  protected addShare(): void {
    this.shares.insert(0, this.shareForm({ shareName: '', profit: null, subShares: [] }));
  }

  protected addSubShare(index: number): void {
    this.subShares(index).insert(0, this.subShareForm({ subShareName: '', subProfit: null }));
  }

  protected removeShare(index: number): void {
    this.shares.removeAt(index);
  }

  protected removeSubShare(index: number, subIndex: number): void {
    this.subShares(index).removeAt(subIndex);
  }

  protected cancel(): void {
    this.open.set(false);
  }

  protected save(): void {
    // Enter in a field submits the form too: ignore it while a save is running.
    if (this.saving() || !this.canEdit()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    if (this.overAllocated()) {
      return;
    }
    this.saving.set(true);
    this.service
      .saveProration(this.service.prorationRequest(this.shares.getRawValue(), this.prorationId()))
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Proration saved successfully');
          this.open.set(false);
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to save proration'));
        },
      });
  }

  private load(): void {
    this.request?.unsubscribe();
    this.apiPending.set(false);
    this.loading.set(true);
    this.request = this.service
      .proration()
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (proration) => {
          this.prorationId.set(proration.id);
          this.setShares(proration.shares);
        },
        error: (error: unknown) => {
          this.setShares([]);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load proration'));
        },
      });
  }

  /** Nothing saved yet: one empty share to start from (like the reference panel). */
  private setShares(shares: readonly ProrationShare[]): void {
    this.shares.clear();
    const list = shares.length
      ? shares
      : [{ shareName: '', profit: null, subShares: [{ subShareName: '', subProfit: null }] }];
    list.forEach((share) => this.shares.push(this.shareForm(share)));
    this.form.markAsPristine();
  }

  private shareForm(share: ProrationShare): ShareForm {
    return new FormGroup({
      shareName: new FormControl(share.shareName, {
        nonNullable: true,
        validators: [Validators.required, Validators.maxLength(100)],
      }),
      profit: new FormControl<number | null>(share.profit, [Validators.required, percentValidator]),
      subShares: new FormArray(share.subShares.map((sub) => this.subShareForm(sub))),
    });
  }

  private subShareForm(sub: ProrationSubShare): SubShareForm {
    return new FormGroup({
      subShareName: new FormControl(sub.subShareName, {
        nonNullable: true,
        validators: [Validators.required, Validators.maxLength(100)],
      }),
      subProfit: new FormControl<number | null>(sub.subProfit, [
        Validators.required,
        percentValidator,
      ]),
    });
  }
}
