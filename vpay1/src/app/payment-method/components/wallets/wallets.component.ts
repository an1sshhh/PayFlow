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

/** Wallets tab: wallet providers (code, name, logo, status). */
@Component({
  selector: 'app-wallets',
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
  templateUrl: './wallets.component.html',
  styleUrls: ['./wallets.component.scss'],
})
export class WalletsComponent extends MethodListBase {
  protected readonly model: PaymentMethodKind = 'wallets';
  protected readonly entityLabel = signal('Wallet').asReadonly();
  protected readonly editConfig = computed<EntityConfig>(() =>
    this.configService.getWalletsConfig(),
  );
}
