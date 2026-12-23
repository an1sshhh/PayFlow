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
import { EntityConfig, MethodRow } from '../../payment-method.models';
import { methodColumns, statusFilterOptions } from '../../payment-method.service';
import { MethodListBase } from '../method-list.base';
import { EditBankComponent } from './components/edit-bank/edit-bank.component';
import { ViewBankComponent } from './components/view-bank/view-bank.component';

/** Banks tab: net-banking bank master (code, name, logo, popular, status), sorted by name. */
@Component({
  selector: 'app-banks',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    EditBankComponent,
    ViewBankComponent,
    PfButtonComponent,
    PfIconComponent,
    PfModalComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './banks.component.html',
  styleUrls: ['./banks.component.scss'],
})
export class BanksComponent extends MethodListBase {
  protected readonly model: PaymentMethodKind = 'banks';
  protected readonly entityLabel = signal('Bank').asReadonly();
  protected readonly editConfig = computed<EntityConfig>(() => this.configService.getBanksConfig());

  protected override columns = methodColumns('Bank code', 'Bank name', true);
  protected override readonly statusOptions = statusFilterOptions('Inactive');

  /** Bank shown read-only (View action). */
  protected readonly viewed = signal<MethodRow | null>(null);

  protected override emptyHint(): string {
    return !this.loadError() && !this.filtered() && this.canAdd()
      ? 'Add the banks customers can pay with through net banking.'
      : super.emptyHint();
  }

  protected override openEdit(row: MethodRow, readOnly: boolean): void {
    if (readOnly || !this.canEdit()) {
      this.viewed.set(row);
      this.editEntity.set(this.service.toEditEntity(row, this.logoUrl(row.id)));
      this.editReadOnly.set(true);
      this.editOpen.set(true);
      return;
    }
    this.viewed.set(null);
    super.openEdit(row, false);
  }

  protected override onEditClosed(): void {
    super.onEditClosed();
    this.viewed.set(null);
  }
}
