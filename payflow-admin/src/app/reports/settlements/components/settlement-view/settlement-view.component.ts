import { ChangeDetectionStrategy, Component, input, model, output } from '@angular/core';

import { SelectOption } from '../../../../shared/models/common.model';
import { EditSettlementComponent } from '../../../../settlements/components/edit-settlement/edit-settlement.component';
import { ViewSettlementComponent } from '../../../../settlements/components/view-settlement/view-settlement.component';
import { SettlementViewTarget } from '../../report-settlements.models';

/**
 * Body of 'Settlement Details': the settlement (status, acquirer, period, order summary, the three
 * totals and Print Report) and, in edit mode, the Settlement Actions (Settlement Type, Bank
 * Account, Note, Approve Settlement).
 */
@Component({
  selector: 'app-settlement-view',
  standalone: true,
  imports: [EditSettlementComponent, ViewSettlementComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settlement-view.component.html',
  styleUrls: ['./settlement-view.component.scss'],
})
export class SettlementViewComponent {
  readonly target = input.required<SettlementViewTarget>();
  readonly acquirers = input<SelectOption[]>([]);
  /** 'Edit' access of Reports > Settlements: Approve Settlement. */
  readonly canEdit = input<boolean>(false);

  readonly modalClosed = output<void>();
  readonly settlementUpdated = output<void>();
  /** True while Edit's Approve runs (the host modal binds it to [busy]). */
  readonly busy = model<boolean>(false);
}
