import { Component, input, output } from '@angular/core';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';


@Component({
  selector: 'app-payout-wallet',
  imports: [VmsInputComponent, VmsSelectComponent],
  templateUrl: './payout-wallet.component.html',
  styleUrls: ['./payout-wallet.component.scss']
})
export class PayoutWalletComponent {
  readonly settings = input<any>({ above: 0, aboveCharge: 0, abovePercent: '%', below: 0, belowCharge: 0, belowPercent: '%', fixedFee: 0, taxPercentage: 0 });
  readonly settingsChange = output<any>();

  walletList = ['FreeCharge', 'Google Pay', 'Reliance Jio Money', 'MyJio', 'M Bank', 'Ola Money', 'Paytm', 'Phone Pe'];

  formFields = [
    { label: 'Above', type: 'input' },
    { label: 'Charge', type: 'input' },
    { label: 'percent', type: 'select' },
    { label: 'Below', type: 'input' },
    { label: 'Charge', type: 'input' },
    { label: 'percent', type: 'select' },
    { label: 'Fixed Fees', type: 'input' },
    { label: 'GST %', type: 'input' }
  ];

  percentageOptions = [
    { id: '%', itemName: '%' },
    { id: 'fixed', itemName: 'Fixed' }
  ];

  updateSetting(field: string, value: any) {
    this.settings()[field] = typeof value === 'string' && !isNaN(parseFloat(value)) ? parseFloat(value) : value;
    this.settingsChange.emit(this.settings());
  }
}
