import { FormControl, FormGroup, FormRecord } from '@angular/forms';

import {
  MerchantPaymentMethods,
  PaymentMethod,
  PaymentMethodOption,
} from '../../../../../shared/models';

/** One payment method switch of the BANK SERVICES tab (the four PayFlow methods). */
export interface MethodSwitch {
  method: PaymentMethod;
  label: string;
}

export const METHOD_SWITCHES: readonly MethodSwitch[] = [
  { method: 'card', label: 'Cards' },
  { method: 'upi', label: 'UPI' },
  { method: 'netbanking', label: 'Net banking' },
  { method: 'wallet', label: 'Wallets' },
];

/** A bank or wallet checkbox: an active master, or a saved code no longer listed. */
export interface MethodChoice {
  code: string;
  label: string;
  /** "Popular" (banks) or "Inactive" (a saved code that is not an active master). */
  description: string;
}

/** One list (banks or wallets): "All" or the ticked codes. */
export type MethodListGroup = FormGroup<{
  all: FormControl<boolean>;
  codes: FormRecord<FormControl<boolean>>;
}>;

/** The tab's form; `enabled` per PayFlow method, and the bank / wallet lists. */
export type BankServiceForm = FormGroup<{
  enabled: FormGroup<Record<PaymentMethod, FormControl<boolean>>>;
  banks: MethodListGroup;
  wallets: MethodListGroup;
}>;

/** What the tab loads in one go. */
export interface BankServicePage {
  methods: MerchantPaymentMethods;
  banks: PaymentMethodOption[];
  wallets: PaymentMethodOption[];
}
