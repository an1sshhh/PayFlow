/** Gateway settlements (CONTRACT 12.5, 13.12). Admin only. */
import { Currency } from './common.model';
import { GatewayTxnKind } from './gateway.model';

export type SettlementStatus = 'GENERATED' | 'POSTED';

/** All amounts are integer minor units. */
export interface Settlement {
  id: string;
  gatewayCode: string;
  currency: Currency;
  reference: string;
  periodStart: string;
  periodEnd: string;
  status: SettlementStatus;
  grossAmount: number;
  feeAmount: number;
  refundAmount: number;
  netAmount: number;
  /** Part of feeAmount the gateway kept on late charges PayFlow reversed (booked as platform expense). */
  absorbedFeeAmount?: number;
  paymentCount: number;
  refundCount: number;
  ledgerTransactionId: string | null;
  createdBy: string | null;
  postedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SettlementItem {
  id: string;
  settlementId: string;
  gatewayCode: string;
  kind: GatewayTxnKind;
  gatewayTransactionId: string;
  gatewayRef: string;
  gatewayRefundRef: string | null;
  paymentId: string;
  refundId: string | null;
  merchantId: string | null;
  currency: Currency;
  amount: number;
  fee: number;
  net: number;
  occurredAt: string;
  createdAt: string;
}

/** Entry of `GET /settlements/pending`: what a generation would settle now. */
export interface PendingSettlement {
  gatewayCode: string;
  currency: Currency;
  paymentCount: number;
  refundCount: number;
  grossAmount: number;
  feeAmount: number;
  refundAmount: number;
  netAmount: number;
}

export interface GenerateSettlementRequest {
  gatewayCode: string;
  currency?: Currency;
  /** ISO-8601; default now. */
  periodEnd?: string;
}

export interface SettlementListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  from?: string;
  to?: string;
  gatewayCode?: string;
  status?: SettlementStatus;
  currency?: Currency;
}

export interface SettlementItemListQuery {
  page?: number;
  limit?: number;
  sort?: string;
  kind?: GatewayTxnKind;
}
