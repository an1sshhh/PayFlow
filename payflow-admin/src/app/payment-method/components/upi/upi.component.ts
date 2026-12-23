import { Component, computed, signal } from '@angular/core';
import { ReactiveFormsModule } from '@angular/forms';

import {
  PfButtonComponent,
  PfIconComponent,
  PfModalComponent,
  PfSearchBarComponent,
  PfSelectComponent,
  PfTableCellDirective,
  PfTableComponent,
} from '../../../shared/components';
import { PaymentMethodKind } from '../../../shared/models';
import { EntityConfig } from '../../payment-method.models';
import { CommonEditComponent } from '../common-edit/common-edit.component';
import { MethodListBase } from '../method-list.base';

/** UPI tab: UPI providers (code, name, logo, status). */
@Component({
  selector: 'app-upi',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    CommonEditComponent,
    PfButtonComponent,
    PfIconComponent,
    PfModalComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './upi.component.html',
  styleUrls: ['./upi.component.scss'],
})
export class UpiComponent extends MethodListBase {
  protected readonly model: PaymentMethodKind = 'upi';
  protected readonly entityLabel = signal('UPI provider').asReadonly();
  protected readonly editConfig = computed<EntityConfig>(() => this.configService.getUpiConfig());
}
