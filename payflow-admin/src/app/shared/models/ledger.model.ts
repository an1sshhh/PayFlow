/** Double-entry ledger postings of a transaction (CONTRACT 9.4, 12.3, 13.11). */
import { Currency, JsonObject } from './common.model';

export type LedgerDirection = 'DEBIT' | 'CREDIT';
export type LedgerTxnType =
  'PAYMENT_CAPTURE' | 'PAYMENT_FEE' | 'REFUND' | 'GATEWAY_SETTLEMENT' | 'ADJUSTMENT';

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
