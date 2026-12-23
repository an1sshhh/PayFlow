import { ChangeDetectionStrategy, Component, input, model, output } from '@angular/core';

import { SelectOption } from '../../../../shared/models/common.model';
import { Settlement } from '../../../../shared/models/settlement.model';
import { NewsettlementComponent } from '../../../../settlements/components/newsettlement/newsettlement.component';
import { NewSettlementPrefill } from '../../../../settlements/settlements.service';

/**
 * Body of 'Search Settlements' (New Settlement): From / To date, acquirer and currency, Search,
 * the unsettled transactions found with the Total Transaction / Settlement / Net Settlement
 * amounts, and Approve. PayFlow settles per acquirer and currency: one settlement covers every
 * unsettled transaction of the acquirer up to the To Date (no per-transaction selection).
 */
@Component({
  selector: 'app-settlement-search',
  standalone: true,
  imports: [NewsettlementComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settlement-search.component.html',
  styleUrls: ['./settlement-search.component.scss'],
})
export class SettlementSearchComponent {
  readonly prefill = input<NewSettlementPrefill | null>(null);
  readonly acquirers = input<SelectOption[]>([]);
  /** 'Edit' access: Approve. */
  readonly canApprove = input<boolean>(false);
  /** True while the settlement is being generated (blocks closing the modal). */
  readonly busy = model<boolean>(false);

  readonly modalClosed = output<void>();
  readonly settlementCreated = output<Settlement>();
}
