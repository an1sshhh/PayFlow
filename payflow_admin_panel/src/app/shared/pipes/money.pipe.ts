import { Pipe, PipeTransform } from '@angular/core';

import { Currency } from '../models/common.model';
import { formatMoney, formatMoneyCompact } from '../utils/money.util';

/**
 * Minor units -> formatted currency.
 *   {{ payment.amount | pfMoney }}                    ₹5,000.00   (INR, en-IN)
 *   {{ payment.amount | pfMoney: payment.currency }}  $50.00
 *   {{ total | pfMoney: 'INR' : 'compact' }}          ₹61.2L
 */
@Pipe({ name: 'pfMoney', standalone: true })
export class MoneyPipe implements PipeTransform {
  transform(
    value: number | null | undefined,
    currency: Currency | string | null = 'INR',
    display: 'full' | 'compact' = 'full',
    fallback = '-',
  ): string {
    return display === 'compact'
      ? formatMoneyCompact(value, currency, fallback)
      : formatMoney(value, currency, fallback);
  }
}
