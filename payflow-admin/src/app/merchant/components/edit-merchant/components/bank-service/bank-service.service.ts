import { Injectable, inject } from '@angular/core';
import { FormControl, FormGroup, FormRecord } from '@angular/forms';
import { Observable, forkJoin } from 'rxjs';

import {
  MerchantMethodSelection,
  MerchantPaymentMethods,
  PAYMENT_METHODS,
  PaymentMethod,
  PaymentMethodOption,
  ReplaceMerchantPaymentMethodsRequest,
} from '../../../../../shared/models';
import { ApiService, toData } from '../../../../../shared/services';
import {
  BankServiceForm,
  BankServicePage,
  MethodChoice,
  MethodListGroup,
} from './bank-service.models';

const endpoint = (merchantId: string): string =>
  `merchants/${encodeURIComponent(merchantId)}/payment-methods`;
const BANK_OPTIONS_ENDPOINT = 'payment-methods/banks/options';
const WALLET_OPTIONS_ENDPOINT = 'payment-methods/wallets/options';
/** The tab shows a load failure itself (banner + Retry): no interceptor toast for the reads. */
const QUIET = { skipErrorToast: true } as const;

const flag = (value = false): FormControl<boolean> => new FormControl(value, { nonNullable: true });

/**
 * BANK SERVICES: the merchant's payment methods (`GET` / `PUT /merchants/:id/payment-methods`)
 * and the active bank and wallet masters (`GET /payment-methods/:kind/options`). Stored only:
 * they narrow what the hosted checkout shows and never refuse a payment.
 */
@Injectable({ providedIn: 'root' })
export class BankServiceService {
  private readonly api = inject(ApiService);

  /** The merchant's methods and both option lists; fails when one of them fails (quiet: no toast). */
  load(merchantId: string): Observable<BankServicePage> {
    return forkJoin({
      methods: this.api
        .get<MerchantPaymentMethods>(endpoint(merchantId), null, QUIET)
        .pipe(toData()),
      banks: this.api.get<PaymentMethodOption[]>(BANK_OPTIONS_ENDPOINT, null, QUIET).pipe(toData()),
      wallets: this.api
        .get<PaymentMethodOption[]>(WALLET_OPTIONS_ENDPOINT, null, QUIET)
        .pipe(toData()),
    });
  }

  /** Full replace. */
  save(
    merchantId: string,
    body: ReplaceMerchantPaymentMethodsRequest,
  ): Observable<MerchantPaymentMethods> {
    return this.api.put<MerchantPaymentMethods>(endpoint(merchantId), body).pipe(toData());
  }

  createForm(): BankServiceForm {
    const list = (): MethodListGroup =>
      new FormGroup({ all: flag(true), codes: new FormRecord<FormControl<boolean>>({}) });
    return new FormGroup({
      enabled: new FormGroup({
        card: flag(true),
        upi: flag(true),
        netbanking: flag(true),
        wallet: flag(true),
      }),
      banks: list(),
      wallets: list(),
    });
  }

  /**
   * Checkboxes of a list: the active masters (by name), then any saved code that is not one of
   * them (an inactive or renamed master), so a saved choice is never dropped silently.
   */
  choices(
    options: readonly PaymentMethodOption[],
    selection: MerchantMethodSelection,
  ): MethodChoice[] {
    const listed = new Set(options.map((option) => option.code));
    const saved = selection === 'all' ? [] : selection.filter((code) => !listed.has(code));
    return [
      ...options.map((option) => ({
        code: option.code,
        label: option.name || option.code,
        description: option.popular ? 'Popular' : '',
      })),
      ...[...new Set(saved)].map((code) => ({ code, label: code, description: 'Inactive' })),
    ];
  }

  /** Fills the form from the API; one checkbox per choice ("All" ticks every one). */
  fill(
    form: BankServiceForm,
    methods: MerchantPaymentMethods,
    banks: readonly MethodChoice[],
    wallets: readonly MethodChoice[],
  ): void {
    for (const method of PAYMENT_METHODS) {
      form.controls.enabled.controls[method].setValue(methods[method].enabled === true, {
        emitEvent: false,
      });
    }
    this.fillList(form.controls.banks, banks, methods.netbanking.banks);
    this.fillList(form.controls.wallets, wallets, methods.wallet.wallets);
    form.markAsPristine();
  }

  /** Body of the PUT: "All" -> 'all', else the ticked codes in list order. */
  toRequest(form: BankServiceForm): ReplaceMerchantPaymentMethodsRequest {
    const value = form.getRawValue();
    const enabled = (method: PaymentMethod): boolean => value.enabled[method] === true;
    const selection = (list: {
      all: boolean;
      codes: Record<string, boolean>;
    }): MerchantMethodSelection =>
      list.all
        ? 'all'
        : Object.entries(list.codes)
            .filter(([, on]) => on)
            .map(([code]) => code);
    return {
      card: { enabled: enabled('card') },
      upi: { enabled: enabled('upi') },
      netbanking: { enabled: enabled('netbanking'), banks: selection(value.banks) },
      wallet: { enabled: enabled('wallet'), wallets: selection(value.wallets) },
    };
  }

  /**
   * "All" on: every checkbox is ticked and locked. "All" off: the checkboxes unlock as they
   * are (so turning All off starts from everything ticked).
   */
  syncList(list: MethodListGroup, readOnly: boolean): void {
    const codes = list.controls.codes;
    if (list.controls.all.value) {
      for (const control of Object.values(codes.controls)) {
        control.setValue(true, { emitEvent: false });
      }
      codes.disable({ emitEvent: false });
    } else if (!readOnly) {
      codes.enable({ emitEvent: false });
    }
  }

  private fillList(
    list: MethodListGroup,
    choices: readonly MethodChoice[],
    selection: MerchantMethodSelection,
  ): void {
    const codes = list.controls.codes;
    for (const key of Object.keys(codes.controls)) {
      codes.removeControl(key, { emitEvent: false });
    }
    const all = selection === 'all';
    const ticked = new Set(all ? [] : selection);
    for (const choice of choices) {
      codes.addControl(choice.code, flag(all || ticked.has(choice.code)), { emitEvent: false });
    }
    list.controls.all.setValue(all, { emitEvent: false });
  }
}
