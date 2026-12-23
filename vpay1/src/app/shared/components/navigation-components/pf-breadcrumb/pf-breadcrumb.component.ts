import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Params, RouterLink } from '@angular/router';

import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';

export interface BreadcrumbItem {
  label: string;
  /** Router link; the last item is the current page and is never a link. */
  link?: string | readonly (string | number)[];
  /** Query params of the link (e.g. `{ tab: 'routing' }` to reopen a tab). */
  queryParams?: Params | null;
}

/**
 * Breadcrumb trail for detail pages.
 *
 *   <pf-breadcrumb [items]="[{ label: 'Transactions', link: '/transactions' }, { label: payment.id }]"></pf-breadcrumb>
 */
@Component({
  selector: 'pf-breadcrumb',
  standalone: true,
  imports: [RouterLink, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-breadcrumb.component.html',
  styleUrls: ['./pf-breadcrumb.component.scss'],
})
export class PfBreadcrumbComponent {
  readonly items = input.required<readonly BreadcrumbItem[]>();
}
