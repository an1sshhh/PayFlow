import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

import { BreadcrumbItem, PfPageHeaderComponent } from '../../../shared/components';
import { ViewSettlementComponent } from '../view-settlement/view-settlement.component';

/** /settlements/:settlementId - deep link to the 'View Settlement Details' content. */
@Component({
  selector: 'app-settlement-page',
  standalone: true,
  imports: [PfPageHeaderComponent, ViewSettlementComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settlement-page.component.html',
  styleUrls: ['./settlement-page.component.scss'],
})
export class SettlementPageComponent {
  private readonly route = inject(ActivatedRoute);

  protected readonly settlementId = this.route.snapshot.paramMap.get('settlementId') ?? '';
  protected readonly breadcrumbs: BreadcrumbItem[] = [
    { label: 'Settlements', link: '/settlements' },
    { label: this.settlementId },
  ];
}
