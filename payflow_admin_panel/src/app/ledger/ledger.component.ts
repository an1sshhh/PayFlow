import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { finalize } from 'rxjs';

import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfStatsWidgetComponent,
  PfTab,
  PfTabsComponent,
} from '../shared/components';
import { CURRENCY_OPTIONS, Currency, DEFAULT_CURRENCY } from '../shared/models/common.model';
import { ApiService } from '../shared/services/api.service';
import { UserService } from '../shared/services/user.service';
import { formatDateTime, formatMoney } from '../shared/utils';
import { LedgerAccountsComponent } from './ledger-accounts/ledger-accounts.component';
import { LedgerTransactionsComponent } from './ledger-transactions/ledger-transactions.component';
import { LedgerTrialBalanceComponent } from './ledger-trial-balance/ledger-trial-balance.component';
import { LedgerBalanceView, LedgerService } from './ledger.service';

type LedgerTab = 'transactions' | 'accounts' | 'trial-balance';

/** Merchant balance, journal entries, accounts and the trial balance. Read-only for everyone. */
@Component({
  selector: 'app-ledger',
  standalone: true,
  imports: [
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfStatsWidgetComponent,
    PfTabsComponent,
    LedgerAccountsComponent,
    LedgerTransactionsComponent,
    LedgerTrialBalanceComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './ledger.component.html',
  styleUrls: ['./ledger.component.scss'],
})
export class LedgerComponent implements OnInit {
  private readonly service = inject(LedgerService);
  private readonly userService = inject(UserService);

  protected readonly isAdmin = this.userService.isAdmin;
  protected readonly isAllMerchants = this.userService.isAllMerchants;
  protected readonly merchantName = this.userService.activeMerchantName;
  protected readonly canViewTransactions = this.userService.canViewPage(
    PAGE_PERMISSIONS.ledgerTransactions,
  );

  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly currency = signal<Currency>(DEFAULT_CURRENCY);

  protected readonly balanceLoading = signal(false);
  protected readonly balance = signal<LedgerBalanceView | null>(null);
  protected readonly balanceError = signal<string | null>(null);

  protected readonly tabs = computed<PfTab[]>(() => [
    ...(this.canViewTransactions
      ? [{ id: 'transactions', label: 'Journal entries', icon: 'file-text' } satisfies PfTab]
      : []),
    { id: 'accounts', label: 'Accounts', icon: 'wallet' },
    ...(this.isAdmin()
      ? [{ id: 'trial-balance', label: 'Trial balance', icon: 'ledger' } satisfies PfTab]
      : []),
  ]);
  protected readonly tab = signal<LedgerTab>(
    this.canViewTransactions ? 'transactions' : 'accounts',
  );

  protected readonly balanceHint = computed(() => {
    const balance = this.balance();
    if (!balance) {
      return '';
    }
    return balance.lastPostedAt
      ? `Last posting ${formatDateTime(balance.lastPostedAt)}`
      : 'No postings yet';
  });

  protected readonly debitedHint = computed(() => {
    const balance = this.balance();
    return balance
      ? `Captures; ${formatMoney(balance.totalDebits, balance.currency)} debited for fees and refunds`
      : '';
  });

  ngOnInit(): void {
    this.loadBalance();
  }

  protected selectTab(tabId: string): void {
    this.tab.set(tabId as LedgerTab);
  }

  protected onCurrency(value: string | number | boolean | null): void {
    if (typeof value === 'string' && value !== this.currency()) {
      this.currency.set(value as Currency);
      this.loadBalance();
    }
  }

  protected loadBalance(): void {
    // The balance belongs to one merchant: an admin looking at every merchant has none.
    if (this.isAllMerchants()) {
      this.balance.set(null);
      return;
    }
    this.balanceLoading.set(true);
    this.balanceError.set(null);
    this.service
      .getBalance(this.currency(), { skipErrorToast: true })
      .pipe(finalize(() => this.balanceLoading.set(false)))
      .subscribe({
        next: (balance) => this.balance.set(this.service.toBalanceView(balance)),
        error: (error: unknown) => {
          this.balance.set(null);
          this.balanceError.set(ApiService.toApiError(error).message);
        },
      });
  }
}
