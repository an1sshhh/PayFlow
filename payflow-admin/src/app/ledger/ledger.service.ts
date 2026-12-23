import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { PfListItem } from '../shared/components';
import { ApiResponse, Currency, SelectOption } from '../shared/models/common.model';
import {
  LEDGER_ACCOUNT_KINDS,
  LEDGER_TXN_TYPES,
  LedgerAccount,
  LedgerAccountListQuery,
  LedgerDirection,
  LedgerEntry,
  LedgerEntryListQuery,
  LedgerOwnerType,
  LedgerTransaction,
  LedgerTransactionListQuery,
  MerchantBalance,
  TrialBalance,
} from '../shared/models/ledger.model';
import { ApiRequestOptions, ApiService, toData } from '../shared/services/api.service';
import { gatewayLabel, humanize } from '../shared/utils';

/** One debit / credit line of a journal entry, as a table row. */
export interface LedgerJournalRow {
  id: string;
  accountId: string;
  accountCode: string;
  accountLabel: string;
  direction: LedgerDirection;
  debit: number | null;
  credit: number | null;
  currency: Currency;
}

/** 'Payment Type' of a journal entry seen from the merchant (reference panel Credit / Debit). */
export type LedgerPaymentType = 'Credit' | 'Debit';

/** Balance tiles of the ledger page (minor units). */
export interface LedgerBalanceView {
  currency: Currency;
  balance: number;
  available: number;
  pending: number;
  totalCredits: number;
  totalDebits: number;
  lastPostedAt: string | null;
  hasAccount: boolean;
}

const OWNER_TYPES: readonly LedgerOwnerType[] = ['MERCHANT', 'GATEWAY', 'PLATFORM'];

const ACCOUNT_KIND_LABELS: Record<string, string> = {
  merchant_payable: 'Merchant payable',
  gateway_receivable: 'Gateway receivable',
  platform_revenue: 'Platform revenue',
  platform_bank: 'Platform bank',
  platform_expense: 'Platform expense (absorbed acquirer fees)',
};

/** Double-entry ledger (`/core/ledger`, CONTRACT 12.3, 13.11). Read-only. */
@Injectable({ providedIn: 'root' })
export class LedgerService {
  private readonly api = inject(ApiService);

  // ── API ──────────────────────────────────────────────────────────────────

  getBalance(currency: Currency, options: ApiRequestOptions = {}): Observable<MerchantBalance> {
    return this.api.get<MerchantBalance>('ledger/balance', { currency }, options).pipe(toData());
  }

  getTrialBalance(currency: Currency, options: ApiRequestOptions = {}): Observable<TrialBalance> {
    return this.api.get<TrialBalance>('ledger/trial-balance', { currency }, options).pipe(toData());
  }

  listAccounts(
    query: LedgerAccountListQuery,
    options: ApiRequestOptions = {},
  ): Observable<ApiResponse<LedgerAccount[]>> {
    return this.api.get<LedgerAccount[]>('ledger/accounts', query, options);
  }

  listAccountEntries(
    accountId: string,
    query: LedgerEntryListQuery,
  ): Observable<ApiResponse<LedgerEntry[]>> {
    return this.api.get<LedgerEntry[]>(`ledger/accounts/${accountId}/entries`, query);
  }

  listTransactions(
    query: LedgerTransactionListQuery,
  ): Observable<ApiResponse<LedgerTransaction[]>> {
    return this.api.get<LedgerTransaction[]>('ledger/transactions', query);
  }

  // ── Mapping ──────────────────────────────────────────────────────────────

  toBalanceView(balance: MerchantBalance): LedgerBalanceView {
    const pending = balance.pendingBalance ?? 0;
    return {
      currency: balance.currency,
      balance: balance.balance,
      available: balance.availableBalance ?? balance.balance - pending,
      pending,
      totalCredits: balance.totalCredits,
      totalDebits: balance.totalDebits,
      lastPostedAt: balance.lastPostedAt,
      hasAccount: balance.accountId !== null,
    };
  }

  /** `merchant_payable:mer_x:INR` -> `Merchant payable - mer_x (INR)`. */
  accountLabel(code: string): string {
    const [kind, ...rest] = code.split(':');
    const label = ACCOUNT_KIND_LABELS[kind] ?? humanize(kind);
    if (rest.length === 0) {
      return label;
    }
    const currency = rest[rest.length - 1];
    const owner = rest.slice(0, -1).join(':');
    if (!owner) {
      return `${label} (${currency})`;
    }
    const ownerLabel = kind === 'gateway_receivable' ? gatewayLabel(owner) : owner;
    return `${label} - ${ownerLabel} (${currency})`;
  }

  /** Debit / credit lines of a journal entry, debits first. */
  journalLines(transaction: LedgerTransaction): LedgerJournalRow[] {
    return [...transaction.lines]
      .map((line, index) => ({ line, index }))
      .sort((a, b) =>
        a.line.direction === b.line.direction
          ? a.index - b.index
          : a.line.direction === 'DEBIT'
            ? -1
            : 1,
      )
      .map(({ line, index }) => ({
        id: `${transaction.id}-${index}`,
        accountId: line.accountId,
        accountCode: line.accountCode,
        accountLabel: this.accountLabel(line.accountCode),
        direction: line.direction,
        debit: line.direction === 'DEBIT' ? line.amount : null,
        credit: line.direction === 'CREDIT' ? line.amount : null,
        currency: transaction.currency,
      }));
  }

  /** Integer sums of both sides of a journal entry. */
  journalTotals(transaction: LedgerTransaction): {
    debits: number;
    credits: number;
    balanced: boolean;
  } {
    let debits = 0;
    let credits = 0;
    for (const line of transaction.lines) {
      if (line.direction === 'DEBIT') {
        debits += line.amount;
      } else {
        credits += line.amount;
      }
    }
    return { debits, credits, balanced: debits === credits };
  }

  transactionTypeOptions(): SelectOption[] {
    return LEDGER_TXN_TYPES.map((type) => ({ value: type, label: humanize(type) }));
  }

  accountKindOptions(): SelectOption[] {
    return LEDGER_ACCOUNT_KINDS.map((kind) => ({ value: kind, label: humanize(kind) }));
  }

  ownerTypeOptions(): SelectOption[] {
    return OWNER_TYPES.map((type) => ({ value: type, label: humanize(type) }));
  }

  /** The search box accepts a payment, refund or settlement id. */
  referenceFilter(search: string): Partial<LedgerTransactionListQuery> {
    const value = search.trim();
    if (value.startsWith('pay_')) {
      return { paymentId: value };
    }
    if (value.startsWith('ref_')) {
      return { refundId: value };
    }
    if (value.startsWith('stl_')) {
      return { settlementId: value };
    }
    return {};
  }

  /** The transaction id of a journal entry: payment, else refund, else settlement, else its own. */
  entryReference(transaction: LedgerTransaction): string {
    return (
      transaction.paymentId ?? transaction.refundId ?? transaction.settlementId ?? transaction.id
    );
  }

  /**
   * Credit / Debit of the merchant's payable account in the entry (what PayFlow owes the merchant
   * went up or down); null when the entry does not touch a merchant.
   */
  paymentType(transaction: LedgerTransaction): LedgerPaymentType | null {
    const line = transaction.lines.find((entry) =>
      entry.accountCode.startsWith('merchant_payable:'),
    );
    if (!line) {
      return null;
    }
    return line.direction === 'CREDIT' ? 'Credit' : 'Debit';
  }

  /** Fields of the 'View Ledger Entry' modal. */
  entryItems(transaction: LedgerTransaction, merchantName: string | null): PfListItem[] {
    const sums = this.journalTotals(transaction);
    return [
      { label: 'Message', value: transaction.description || '-', fullWidth: true },
      { label: 'Merchant', value: merchantName ?? transaction.merchantId ?? 'Platform' },
      {
        label: 'Transaction ID',
        value: this.entryReference(transaction),
        type: 'code',
        copyable: true,
      },
      { label: 'Payment type', value: this.paymentType(transaction) ?? '-' },
      {
        label: 'Amount',
        value: transaction.totalAmount,
        type: 'money',
        currency: transaction.currency,
      },
      {
        label: 'Balance',
        value: sums.balanced ? 'Debits = credits' : 'Unbalanced',
        hint: 'Journal entry check: total debits against total credits',
      },
      { label: 'Transaction date', value: transaction.postedAt, type: 'date' },
      { label: 'Type', value: humanize(transaction.type) },
    ];
  }
}
