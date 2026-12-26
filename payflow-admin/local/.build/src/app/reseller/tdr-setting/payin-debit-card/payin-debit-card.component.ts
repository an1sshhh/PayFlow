import { Component, input, output } from '@angular/core';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';

import { FormsModule } from '@angular/forms';

@Component({
  selector: 'app-payin-debit-card',
  imports: [VmsInputComponent, FormsModule],
  templateUrl: './payin-debit-card.component.html',
  styleUrls: ['./payin-debit-card.component.scss']
})
export class PayinDebitCardComponent {
  readonly settings = input<any>({ percentage: 0, fixedFee: 0, taxPercentage: 0 });
  readonly settingsChange = output<any>();

  onSettingChange(field: string, value: any) {
    this.settings()[field] = parseFloat(value) || 0;
    this.settingsChange.emit(this.settings());
  }
}
