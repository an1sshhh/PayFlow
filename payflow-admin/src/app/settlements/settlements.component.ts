import { ChangeDetectionStrategy, Component } from '@angular/core';

import { MENU_PERMISSIONS } from '../app.permissions';
import { SettlementListComponent } from './components/settlement-list/settlement-list.component';

/** Payments > Settlements: unsettled and settled transactions per acquirer. */
@Component({
  selector: 'app-settlements',
  standalone: true,
  imports: [SettlementListComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settlements.component.html',
  styleUrls: ['./settlements.component.scss'],
})
export class SettlementsComponent {
  protected readonly permission = MENU_PERMISSIONS.settlements;
}
