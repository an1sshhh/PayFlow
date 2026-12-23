import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { Subscription, finalize } from 'rxjs';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfNotificationBannerComponent,
  PfStatsWidgetComponent,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import { Currency, DEFAULT_CURRENCY } from '../../../shared/models/common.model';
import { TrialBalance, TrialBalanceAccount } from '../../../shared/models/ledger.model';
import { MoneyPipe } from '../../../shared/pipes';
import { ApiService } from '../../../shared/services/api.service';
import { humanize } from '../../../shared/utils';
import { LedgerService } from '../../ledger.service';

/** An account row with its kind in words for the sub-line ('Gateway receivable'). */
type TrialBalanceRow = TrialBalanceAccount & { kindLabel: string };

/** Sum of all debits vs all credits per currency (admin only). */
@Component({
  selector: 'app-ledger-trial-balance',
  standalone: true,
  imports: [
    MoneyPipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfNotificationBannerComponent,
    PfStatsWidgetComponent,
    PfTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ledger-trial-balance.component.html',
  styleUrls: ['./ledger-trial-balance.component.scss'],
})
export class LedgerTrialBalanceComponent {
  private readonly service = inject(LedgerService);

  readonly currency = input<Currency>(DEFAULT_CURRENCY);

  protected readonly loading = signal(false);
  protected readonly trialBalance = signal<TrialBalance | null>(null);
  protected readonly loadError = signal<string | null>(null);
  private request: Subscription | null = null;

  private readonly columns: PfTableColumn<TrialBalanceRow>[] = [
    { key: 'code', label: 'Account', mono: true, subKey: 'kindLabel' },
    { key: 'type', label: 'Type', format: (row) => humanize(row.type), hideOn: 'mobile' },
    {
      key: 'normalSide',
      label: 'Normal side',
      format: (row) => humanize(row.normalSide),
      hideOn: 'tablet',
    },
    { key: 'debitTotal', label: 'Debits', type: 'money', align: 'right' },
    { key: 'creditTotal', label: 'Credits', type: 'money', align: 'right' },
    { key: 'balance', label: 'Balance', type: 'money', align: 'right', hideOn: 'mobile' },
  ];

  /** Money columns use the currency of the report (its rows carry none). */
  protected readonly rows = computed<TrialBalanceRow[]>(() =>
    (this.trialBalance()?.accounts ?? []).map((account) => ({
      ...account,
      kindLabel: humanize(account.kind),
    })),
  );
  protected readonly tableColumns = computed<PfTableColumn<TrialBalanceRow>[]>(() => {
    const currency = this.trialBalance()?.currency ?? this.currency();
    return this.columns.map((column) =>
      column.type === 'money' ? { ...column, currency } : column,
    );
  });
  protected readonly difference = computed(() => {
    const trialBalance = this.trialBalance();
    return trialBalance ? trialBalance.totalDebits - trialBalance.totalCredits : 0;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.request?.unsubscribe());
    effect(() => {
      const currency = this.currency();
      untracked(() => this.load(currency));
    });
  }

  /** Reloads the report (the page header's refresh). */
  refresh(): void {
    this.load();
  }

  protected load(currency: Currency = this.currency()): void {
    // A newer currency wins over a response still in flight.
    this.request?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(null);
    this.request = this.service
      .getTrialBalance(currency, { skipErrorToast: true })
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (trialBalance) => this.trialBalance.set(trialBalance),
        error: (error: unknown) => {
          this.trialBalance.set(null);
          const apiError = ApiService.toApiError(error);
          this.loadError.set(
            apiError.requestId
              ? `${apiError.message} (request ${apiError.requestId})`
              : apiError.message,
          );
        },
      });
  }
}
