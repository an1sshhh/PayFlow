import { Component, input, output } from '@angular/core';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';

import { FormsModule } from '@angular/forms';

@Component({
  selector: 'app-payin-credit-card',
  imports: [VmsInputComponent, FormsModule],
  templateUrl: './payin-credit-card.component.html',
  styleUrl: './payin-credit-card.component.scss'
})
export class PayinCreditCardComponent {
  readonly settings = input<any>({ percentage: 0, fixedFee: 0, taxPercentage: 0 });
  readonly settingsChange = output<any>();

  onSettingChange(field: string, value: any) {
    this.settings()[field] = parseFloat(value) || 0;
    this.settingsChange.emit(this.settings());
  }
}
