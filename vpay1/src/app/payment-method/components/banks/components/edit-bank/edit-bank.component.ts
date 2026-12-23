import { Component, inject, input, output } from '@angular/core';

import { PaymentMethodConfigService } from '../../../../payment-method-config.service';
import { EditEntity, EntityConfig } from '../../../../payment-method.models';
import { CommonEditComponent } from '../../../common-edit/common-edit.component';

/**
 * Add / edit form of a bank: Bank Code, Bank Name, Bank Logo (image upload) and Status.
 * Opened in the Banks tab modal; saving goes through the generic payment-method save.
 */
@Component({
  selector: 'app-edit-bank',
  standalone: true,
  imports: [CommonEditComponent],
  templateUrl: './edit-bank.component.html',
  styleUrls: ['./edit-bank.component.scss'],
})
export class EditBankComponent {
  private readonly configService = inject(PaymentMethodConfigService);

  /** Bank to edit, null to add one. */
  readonly bank = input<EditEntity | null>(null);
  /** False = view only. */
  readonly isEdit = input<boolean>(true);

  readonly saved = output<string>();
  readonly cancelled = output<void>();
  readonly busyChange = output<boolean>();

  protected readonly config: EntityConfig = this.configService.getBanksConfig();
}
