import { Component, computed, input } from '@angular/core';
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
import { PaymentMethodCardType, PaymentMethodKind } from '../../../shared/models';
import { EntityConfig, inSentence } from '../../payment-method.models';
import { CommonEditComponent } from '../common-edit/common-edit.component';
import { MethodListBase } from '../method-list.base';

/** Debit Card and Credit Card tabs: the cards master filtered by `cardType`. */
@Component({
  selector: 'app-credit-card',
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
  templateUrl: './credit-card.component.html',
  styleUrls: ['./credit-card.component.scss'],
})
export class CreditCardComponent extends MethodListBase {
  /** Card type of the tab; new cards are created with it. */
  readonly type = input<PaymentMethodCardType>('DEBIT');

  protected readonly model: PaymentMethodKind = 'cards';
  protected readonly cardTypeName = computed(() =>
    this.type() === 'CREDIT' ? 'Credit card' : 'Debit card',
  );

  protected readonly entityLabel = this.cardTypeName;
  protected readonly addLabel = computed(() => `Add ${inSentence(this.cardTypeName())}`);
  protected readonly editConfig = computed<EntityConfig>(() =>
    this.configService.getCardsConfig(this.cardTypeName()),
  );

  protected override cardType(): PaymentMethodCardType {
    return this.type();
  }
}
