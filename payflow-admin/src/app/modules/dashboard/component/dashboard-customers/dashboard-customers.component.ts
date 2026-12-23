import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import {
  PfCardComponent,
  PfEmptyStateComponent,
  PfIconComponent,
  PfProgressBarComponent,
} from '../../../../shared/components';
import { EMPTY_HINT, count, countOf, pct } from '../../dashboard-format.util';
import { CustomerView } from '../../dashboard.models';

/**
 * Customer behaviour (aggregate counts only, no personal data): headline numbers, where customers
 * ended up (each counted once, by their best result) and how often they transacted.
 */
@Component({
  selector: 'app-dashboard-customers',
  standalone: true,
  imports: [PfCardComponent, PfEmptyStateComponent, PfIconComponent, PfProgressBarComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './dashboard-customers.component.html',
  styleUrls: ['./dashboard-customers.component.scss'],
})
export class DashboardCustomersComponent {
  readonly view = input<CustomerView | null>(null);
  /** Transactions without a customer email (not counted). */
  readonly withoutEmail = input<number>(0);
  readonly loading = input<boolean>(false);

  protected readonly count = count;
  protected readonly countOf = countOf;
  protected readonly emptyHint = EMPTY_HINT;
  protected readonly pct = pct;
  protected readonly skeletonRows = [1, 2, 3];

  protected colorOf(property: string): string {
    return `var(${property})`;
  }
}
