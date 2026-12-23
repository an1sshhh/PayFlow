import { SelectOption } from '../shared/models/common.model';

/** How a settlement was paid out (reference panel 'Settlement Type'). */
export type SettlementPayoutType = 'BANK' | 'PAYOUT' | 'MANUAL';

export const SETTLEMENT_TYPE_OPTIONS: SelectOption<SettlementPayoutType>[] = [
  { value: 'BANK', label: 'Bank' },
  { value: 'PAYOUT', label: 'Payout' },
  { value: 'MANUAL', label: 'Manual' },
];

export const SETTLEMENT_NOTE_MAX = 200;

/** Body of `POST base/settlement/:id/settle` (planned). */
export interface SettleSettlementRequest {
  settlement_type: SettlementPayoutType;
  bankaccount: string;
  note: string;
}

/** A bank account a settlement can be paid into (planned list). */
export interface SettlementBankAccount {
  id: string;
  name: string;
  accountNumber: string;
}
