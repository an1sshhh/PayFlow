import { Component } from '@angular/core';
import { CommonModule, DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsTableComponent } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTextAreaComponent } from '../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsCardComponent } from '../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsEmptyStateComponent } from '../../../shared/components/ui-components/vms-empty-state/vms-empty-state.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsAlertComponent } from '../../../shared/components/notification-components/vms-alert/vms-alert.component';
import { BaseSettlementComponent } from '../base-settlement.component';

@Component({
  selector: 'app-edit-settelement',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsTableComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsTextAreaComponent,
    VmsCardComponent,
    VmsSpinnerComponent,
    VmsEmptyStateComponent,
    VmsPaginationComponent,
    VmsAlertComponent
  ],
  providers: [DatePipe],
  templateUrl: './edit-settelement.component.html',
  styleUrls: ['./edit-settelement.component.scss']
})
export class EditSettelementComponent extends BaseSettlementComponent {
  override action = 'edit';
}
