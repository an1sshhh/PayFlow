import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { Params, RouterLink } from '@angular/router';

import {
  BreadcrumbItem,
  PfBreadcrumbComponent,
} from '../../navigation-components/pf-breadcrumb/pf-breadcrumb.component';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';

/**
 * The header of every page (renders the `.page-header` layout class).
 *
 *   <pf-page-header title="Transactions" subtitle="Every payment routed through PayFlow">
 *     <pf-button page-actions label="New test payment" icon="plus" (clicked)="create()"></pf-button>
 *   </pf-page-header>
 *
 *   <pf-page-header title="Edit rule" backLink="/merchant-route/edit/mer_1"
 *                   [backQueryParams]="{ tab: 'routing' }" backLabel="Smart routing"></pf-page-header>
 *
 *   <pf-page-header title="View transaction" [subtitle]="payment.id" [subtitleMono]="true"></pf-page-header>
 *
 *   <pf-page-header [title]="payment.id" backLink="/transactions"
 *                   [breadcrumbs]="[{ label: 'Transactions', link: '/transactions' }, { label: payment.id }]">
 *     <pf-badge page-title-extra [status]="payment.status" domain="payment"></pf-badge>
 *   </pf-page-header>
 */
@Component({
  selector: 'pf-page-header',
  standalone: true,
  imports: [RouterLink, PfBreadcrumbComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-page-header.component.html',
  styleUrls: ['./pf-page-header.component.scss'],
})
export class PfPageHeaderComponent {
  readonly title = input.required<string>();
  readonly subtitle = input<string>('');
  readonly breadcrumbs = input<readonly BreadcrumbItem[] | null>(null);
  /** Shows a back arrow linking here. */
  readonly backLink = input<string | readonly (string | number)[] | null>(null);
  /** Query params of the back link (e.g. `{ tab: 'routing' }` to reopen a tab). */
  readonly backQueryParams = input<Params | null>(null);
  readonly backLabel = input<string>('Back');
  /** Renders the subtitle in the mono ID style (the subtitle is an id or reference). */
  readonly subtitleMono = input<boolean>(false);
}
