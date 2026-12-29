import { Signal, effect, inject, signal } from '@angular/core';
import { ApiService } from '../../../../../shared/services/api.service';

/** The base currency of a merchant, such as INR. Empty until it is loaded and when it cannot be loaded. Use it as a field initialiser. */
export function merchantCurrency(merchantId: () => string | null): Signal<string> {
  const api = inject(ApiService);
  const code = signal('');
  effect(onCleanup => {
    const id = merchantId();
    if (!id) return;
    const request = api.get<{ merchantdata?: { basecurrency?: string } }>(`/merchant/basic/byid/${id}`).subscribe({
      next: res => code.set(res?.data?.merchantdata?.basecurrency ?? ''),
      error: () => code.set(''),
    });
    onCleanup(() => request.unsubscribe());
  });
  return code;
}

/** "₹" for INR. The code itself where there is no sign, and nothing for something that is not a currency. */
export function currencySign(code: string): string {
  if (!code) return '';
  try {
    const parts = new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol' }).formatToParts(0);
    return parts.find(part => part.type === 'currency')?.value ?? '';
  } catch {
    return '';
  }
}
