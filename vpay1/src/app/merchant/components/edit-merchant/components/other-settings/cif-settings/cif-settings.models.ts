import { SelectOption } from '../../../../../../shared/models';

export type CifAccessMode = 'off' | 'all' | 'selected';
export type CifApiKey = 'balance_inquiry' | 'customer_reward_inquiry' | 'points_redemption' | 'redemption_void';

/** A customer (CIF) who gets the CIF checkout, and whether card scan is on for them. */
export interface CifCustomer {
  cif: string;
  card_scan: boolean;
}

export const CIF_ACCESS_OPTIONS: SelectOption<CifAccessMode>[] = [
  { value: 'off', label: 'Off: every customer keeps the standard checkout' },
  { value: 'all', label: 'All customers of this merchant' },
  { value: 'selected', label: 'Only the customers in the list below' },
];

export const CIF_APIS: ReadonlyArray<{ key: CifApiKey; label: string }> = [
  { key: 'balance_inquiry', label: 'Balance inquiry' },
  { key: 'customer_reward_inquiry', label: 'Customer reward inquiry' },
  { key: 'points_redemption', label: 'Points redemption' },
  { key: 'redemption_void', label: 'Redemption void' },
];

export const CIF_MAX_LENGTH = 32;
export const CIF_PATTERN = /^[A-Za-z0-9-]{1,32}$/;
