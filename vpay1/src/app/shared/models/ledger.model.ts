/** Double-entry ledger: accounts, transactions, balances (CONTRACT 9.4, 12.3, 13.11). */
import { Currency, JsonObject } from './common.model';

export type LedgerAccountKind =
  'MERCHANT_PAYABLE' | 'GATEWAY_RECEIVABLE' | 'PLATFORM_REVENUE' | 'PLATFORM_BANK' | 'PLATFORM_EXPENSE';
export type LedgerAccountType = 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE' | 'EQUITY';
export type LedgerDirection = 'DEBIT' | 'CREDIT';
export type LedgerOwnerType = 'PLATFORM' | 'MERCHANT' | 'GATEWAY';
export type LedgerTxnType =
  'PAYMENT_CAPTURE' | 'PAYMENT_FEE' | 'REFUND' | 'GATEWAY_SETTLEMENT' | 'ADJUSTMENT';

export const LEDGER_ACCOUNT_KINDS: readonly LedgerAccountKind[] = [
  'MERCHANT_PAYABLE',
  'GATEWAY_RECEIVABLE',
  'PLATFORM_REVENUE',
  'PLATFORM_BANK',
  'PLATFORM_EXPENSE',
];
export const LEDGER_TXN_TYPES: readonly LedgerTxnType[] = [
  'PAYMENT_CAPTURE',
  'PAYMENT_FEE',
  'REFUND',
  'GATEWAY_SETTLEMENT',
  'ADJUSTMENT',
];

/** All totals are integer minor units. */
export interface LedgerAccount {
  id: string;
  code: string;
  kind: LedgerAccountKind;
  name: string;
  type: LedgerAccountType;
  normalSide: LedgerDirection;
  ownerType: LedgerOwnerType;
  /** Merchant id, gateway code, or `null` for platform accounts. */
  ownerId: string | null;
  currency: Currency;
  debitTotal: number;
  creditTotal: number;
  balance: number;
  entryCount: number;
  lastPostedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerLine {
  accountId: string;
  accountCode: string;
  direction: LedgerDirection;
  amount: number;
}

export interface LedgerTransaction {
  id: string;
  type: LedgerTxnType;
  idempotencyKey: string;
  currency: Currency;
  lines: LedgerLine[];
  totalAmount: number;
  description: string;
  merchantId: string | null;
  gatewayCode: string | null;
  paymentId: string | null;
  refundId: string | null;
  settlementId: string | null;
  metadata: JsonObject;
  postedAt: string;
  createdAt: string;
}

/** One line of a transaction seen from an account (`GET /ledger/accounts/:id/entries`). */
export interface LedgerEntry {
  transactionId: string;
  type: LedgerTxnType;
  direction: LedgerDirection;
  amount: number;
  currency: Currency;
  description: string;
  paymentId: string | null;
  refundId: string | null;
  settlementId: string | null;
  postedAt: string;
}

/** `GET /ledger/balance` - what PayFlow owes the merchant. */
export interface MerchantBalance {
  merchantId: string;
  currency: Currency;
  /** `null` when the merchant has no ledger account yet. */
  accountId: string | null;
  balance: number;
  totalCredits: number;
  totalDebits: number;
  lastPostedAt: string | null;
  /** `balance` minus `pendingBalance` (sent by `GET /ledger/balance`). */
  availableBalance?: number;
  /** Merchant's share of captures the gateways have not settled yet (sent by `GET /ledger/balance`). */
  pendingBalance?: number;
}

export interface TrialBalanceAccount {
  id: string;
  code: string;
  kind: LedgerAccountKind;
  type: LedgerAccountType;
  normalSide: LedgerDirection;
  debitTotal: number;
  creditTotal: number;
  balance: number;
}

/** `GET /ledger/trial-balance` (admin). */
export interface TrialBalance {
  currency: Currency;
  totalDebits: number;
  totalCredits: number;
  balanced: boolean;
  accounts: TrialBalanceAccount[];
}

export interface LedgerAccountListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  kind?: LedgerAccountKind;
  currency?: Currency;
  ownerType?: LedgerOwnerType;
}

export interface LedgerEntryListQuery {
  page?: number;
  limit?: number;
  /** On `postedAt`. */
  from?: string;
  to?: string;
}

export interface LedgerTransactionListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  /** On `postedAt`. */
  from?: string;
  to?: string;
  type?: LedgerTxnType[];
  paymentId?: string;
  refundId?: string;
  settlementId?: string;
  gatewayCode?: string;
  currency?: Currency;
}
