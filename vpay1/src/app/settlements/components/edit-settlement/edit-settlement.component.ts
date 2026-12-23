import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../../shared/components';
import { SelectOption } from '../../../shared/models/common.model';
import { DialogService, ToasterService } from '../../../shared/services';
import { apiErrorMessage, isApiPending, revealErrors } from '../../../shared/utils';
import { SETTLEMENT_NOTE_MAX, SETTLEMENT_TYPE_OPTIONS } from '../../settlements.models';
import { SettlementsService } from '../../settlements.service';
import { ViewSettlementComponent } from '../view-settlement/view-settlement.component';

/**
 * 'Edit Settlement': the settlement details plus how it was paid out (Settlement Type, Bank
 * Account for a bank payout, Note) and 'Approve'. The payout record has no PayFlow API yet.
 */
@Component({
  selector: 'app-edit-settlement',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfSelectComponent,
    PfTextAreaComponent,
    ViewSettlementComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './edit-settlement.component.html',
  styleUrls: ['./edit-settlement.component.scss'],
})
export class EditSettlementComponent implements OnInit {
  private readonly service = inject(SettlementsService);
  private readonly toaster = inject(ToasterService);
  private readonly dialog = inject(DialogService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly settlementId = input.required<string>();
  /** Acquirer of the settlement (its bank accounts are listed). */
  readonly gatewayCode = input<string | null>(null);
  readonly acquirers = input<SelectOption[] | null>(null);
  /** Shows the Approve form ('Edit' access on the menu entry). */
  readonly canApprove = input<boolean>(false);
  readonly saved = output<void>();
  readonly cancelled = output<void>();
  /** True while Approve runs; the host modal binds it to [busy] so it cannot close mid-save. */
  readonly busy = model<boolean>(false);

  protected readonly typeOptions = SETTLEMENT_TYPE_OPTIONS;
  protected readonly noteMax = SETTLEMENT_NOTE_MAX;
  protected readonly saving = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly accountsLoading = signal(false);
  protected readonly bankAccounts = signal<SelectOption[]>([]);

  protected readonly form = this.fb.nonNullable.group({
    settlementType: this.fb.control<string | number | boolean | null>(null, Validators.required),
    bankAccount: this.fb.control<string | number | boolean | null>(null),
    note: ['', [Validators.maxLength(SETTLEMENT_NOTE_MAX)]],
  });
  private readonly settlementType = toSignal(this.form.controls.settlementType.valueChanges, {
    initialValue: null,
  });
  protected readonly isBank = computed(() => this.settlementType() === 'BANK');

  ngOnInit(): void {
    this.form.controls.settlementType.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((type) => {
        const bank = this.form.controls.bankAccount;
        if (type === 'BANK') {
          bank.setValidators(Validators.required);
          this.loadBankAccounts();
        } else {
          bank.clearValidators();
          bank.setValue(null);
        }
        bank.updateValueAndValidity({ emitEvent: false });
      });
  }

  protected async approve(): Promise<void> {
    const body = this.service.settleRequest(this.form.getRawValue());
    if (this.form.invalid || !body) {
      revealErrors(this.form);
      if (this.isBank() && !this.form.controls.bankAccount.value) {
        this.toaster.warning('Select a bank account.');
      }
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: 'Settle this account?',
      message: 'The settlement is marked as paid out with the type and note entered.',
      confirmLabel: 'Approve',
      tone: 'primary',
    });
    if (!confirmed) {
      return;
    }
    this.saving.set(true);
    this.busy.set(true);
    this.service
      .settle(this.settlementId(), body)
      .pipe(
        finalize(() => {
          this.saving.set(false);
          this.busy.set(false);
        }),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Settlement approved');
          this.saved.emit();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Error updating settlement'));
        },
      });
  }

  private loadBankAccounts(): void {
    const gatewayCode = this.gatewayCode();
    if (!gatewayCode || this.accountsLoading() || this.bankAccounts().length) {
      return;
    }
    this.accountsLoading.set(true);
    this.service
      .bankAccounts(gatewayCode)
      .pipe(
        finalize(() => this.accountsLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (accounts) =>
          this.bankAccounts.set(
            accounts
              .filter((account) => account.id)
              .map((account) => ({
                value: account.id,
                label: account.name || account.accountNumber,
                ...(account.accountNumber ? { description: account.accountNumber } : {}),
              })),
          ),
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error));
        },
      });
  }
}
