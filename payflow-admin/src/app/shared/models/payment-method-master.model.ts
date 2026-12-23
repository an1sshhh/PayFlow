// Masters > Payment Methods: payment-method masters and BIN ranges (CONTRACT.md sections 13.20,
// 13.21). Platform-wide, staff only.

/** The four master lists: card networks (per card type), UPI apps, net-banking banks, wallets. */
export type PaymentMethodKind = 'cards' | 'upi' | 'banks' | 'wallets';

/** Card type of a cards master entry. */
export type PaymentMethodCardType = 'CREDIT' | 'DEBIT';

export const PAYMENT_METHOD_KINDS: readonly PaymentMethodKind[] = [
  'cards',
  'upi',
  'banks',
  'wallets',
];

/** `GET /core/payment-methods/:kind` row. Every field is always present. */
export interface PaymentMethodMaster {
  /** `pm_...` */
  id: string;
  kind: PaymentMethodKind;
  /** Upper-case, 1-40 of A-Z 0-9 _ . - ; unique per kind (cards: per code + cardType). */
  code: string;
  name: string;
  active: boolean;
  /** Cards only; null on the other kinds. */
  cardType: PaymentMethodCardType | null;
  /** Banks only; false on the other kinds. */
  popular: boolean;
  /** The logo bytes are served by `GET .../:id/logo`, never in the record. */
  hasLogo: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `GET /core/payment-methods/:kind/options`: active entries ordered by name. */
export interface PaymentMethodOption {
  code: string;
  name: string;
  cardType?: PaymentMethodCardType;
  popular?: boolean;
}

/** `POST /core/payment-methods/:kind`. */
export interface CreatePaymentMethodBody {
  code: string;
  name: string;
  active?: boolean;
  /** Required on cards, refused on the other kinds. */
  cardType?: PaymentMethodCardType;
  /** Banks only. */
  popular?: boolean;
}

/** `PATCH /core/payment-methods/:kind/:id`: at least one field. */
export type UpdatePaymentMethodBody = Partial<CreatePaymentMethodBody>;

/** `GET /core/payment-methods/:kind` query. */
export interface PaymentMethodListQuery {
  page?: number;
  limit?: number;
  /** Code or name contains (literal, case-insensitive). */
  search?: string;
  active?: boolean;
  cardType?: PaymentMethodCardType;
  sort?: 'code' | '-code' | 'name' | '-name' | '-createdAt';
}

/** `GET /core/payment-methods/bins` row. Data only: not read at payment time. */
export interface BinRange {
  /** `bin_...` */
  id: string;
  /** ISO-3166 alpha-2. */
  country: string;
  /** Free text 1-40 (not checked against the bank masters). */
  bankCode: string;
  /** Free text 1-40, e.g. VISADC. */
  cardType: string;
  /** 6-8 digits, the same length as binTo. */
  binFrom: string;
  binTo: string;
  active: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `POST /core/payment-methods/bins`. */
export interface CreateBinRangeBody {
  country: string;
  bankCode: string;
  cardType: string;
  binFrom: string;
  binTo: string;
  active?: boolean;
}

/** `PATCH /core/payment-methods/bins/:id`: at least one field. */
export type UpdateBinRangeBody = Partial<CreateBinRangeBody>;

/** `GET /core/payment-methods/bins` query. */
export interface BinRangeListQuery {
  page?: number;
  limit?: number;
  /** Bank code, card type or BIN from contains. */
  search?: string;
  country?: string;
  active?: boolean;
  sort?: 'binFrom' | '-binFrom' | 'createdAt' | '-createdAt';
}

/** `POST /core/payment-methods/bins/upload` (201). `total` = data rows in the file. */
export interface BinUploadResult {
  created: number;
  total: number;
}

/** `409 BIN_RANGE_OVERLAP` details: the stored range in the way. */
export interface BinRangeOverlapDetails {
  conflictingId: string;
  binFrom: string;
  binTo: string;
}
