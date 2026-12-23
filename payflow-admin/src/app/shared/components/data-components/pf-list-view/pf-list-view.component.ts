import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { DatePipe } from '../../../pipes/date.pipe';
import { MoneyPipe } from '../../../pipes/money.pipe';
import { formatNumber, formatPercent } from '../../../utils/money.util';
import { PfBadgeComponent } from '../../ui-components/pf-badge/pf-badge.component';
import { BadgeDomain } from '../../ui-components/pf-badge/pf-badge.mapping';
import { PfCopyButtonComponent } from '../../ui-components/pf-copy-button/pf-copy-button.component';

export type PfListItemType =
  'text' | 'money' | 'date' | 'code' | 'badge' | 'number' | 'percent' | 'boolean';

export interface PfListItem {
  label: string;
  value: string | number | boolean | null | undefined;
  type?: PfListItemType;
  /** money: currency of the value (default INR). */
  currency?: string;
  /** badge: status domain. */
  badgeDomain?: BadgeDomain;
  copyable?: boolean;
  /** Small text under the value. */
  hint?: string | null;
  link?: string | readonly (string | number)[] | null;
  /** Span all columns (long values such as URLs, descriptions). */
  fullWidth?: boolean;
}

/**
 * Label / value grid for detail pages and drawers.
 *
 *   <pf-list-view [columns]="2" [items]="[
 *     { label: 'Payment id', value: payment.id, type: 'code', copyable: true },
 *     { label: 'Amount', value: payment.amount, type: 'money', currency: payment.currency },
 *     { label: 'Status', value: payment.status, type: 'badge', badgeDomain: 'payment' },
 *     { label: 'Created', value: payment.createdAt, type: 'date' }
 *   ]"></pf-list-view>
 */
@Component({
  selector: 'pf-list-view',
  standalone: true,
  imports: [RouterLink, DatePipe, MoneyPipe, PfBadgeComponent, PfCopyButtonComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-list-view.component.html',
  styleUrls: ['./pf-list-view.component.scss'],
})
export class PfListViewComponent {
  readonly items = input<readonly PfListItem[]>([]);
  readonly columns = input<1 | 2 | 3 | 4>(2);
  readonly dense = input<boolean>(false);
  readonly loading = input<boolean>(false);

  protected isEmpty(item: PfListItem): boolean {
    return item.value === null || item.value === undefined || item.value === '';
  }

  protected numberText(item: PfListItem): string {
    return typeof item.value === 'number'
      ? item.type === 'percent'
        ? formatPercent(item.value, 1)
        : formatNumber(item.value)
      : String(item.value);
  }

  protected asNumber(item: PfListItem): number | null {
    return typeof item.value === 'number' ? item.value : null;
  }

  protected asString(item: PfListItem): string {
    return String(item.value ?? '');
  }
}
