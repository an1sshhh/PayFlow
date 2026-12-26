import { Component, input, output } from '@angular/core';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';


interface PayoutSettings {
  above: number;
  aboveCharge: number;
  abovePercent: string;
  below: number;
  belowCharge: number;
  belowPercent: string;
  fixedFee: number;
  gst: number;
  [key: string]: number | string;
}

interface FormField {
  label: string;
  field: keyof PayoutSettings;
  type: 'number' | 'select';
  options?: VmsSelectOption[];
}

@Component({
  selector: 'app-payout-upi',
  imports: [VmsInputComponent, VmsSelectComponent],
  templateUrl: './payout-upi.component.html',
  styleUrl: './payout-upi.component.scss'
})
export class PayoutUpiComponent {
  readonly settings = input<PayoutSettings>({ above: 1, aboveCharge: 1, abovePercent: '%', below: 1, belowCharge: 1, belowPercent: '%', fixedFee: 1, gst: 1 });
  readonly settingsChange = output<PayoutSettings>();

  percentageOptions: VmsSelectOption[] = [
    { id: '%', itemName: '%' },
    { id: 'fixed', itemName: 'Fixed' }
  ];

  mainFormFields: FormField[] = [
    { label: 'Above', field: 'above', type: 'number' },
    { label: 'Charge', field: 'aboveCharge', type: 'number' },
    { label: 'percent', field: 'abovePercent', type: 'select', options: this.percentageOptions },
    { label: 'Below', field: 'below', type: 'number' },
    { label: 'Charge', field: 'belowCharge', type: 'number' },
    { label: 'percent', field: 'belowPercent', type: 'select', options: this.percentageOptions }
  ];

  additionalFields: FormField[] = [
    { label: 'Fixed Fees', field: 'fixedFee', type: 'number' },
    { label: 'GST %', field: 'gst', type: 'number' }
  ];

  onSettingChange(field: keyof PayoutSettings, value: string | number): void {
    const numValue = parseFloat(value.toString()) || 0;
    (this.settings() as Record<string, number | string>)[field] = numValue;
    this.settingsChange.emit(this.settings());
  }

  onPercentageChange(field: keyof PayoutSettings, value: VmsSelectOption | VmsSelectOption[]): void {
    const selectedValue = Array.isArray(value) ? value[0]?.id : value?.id;
    (this.settings() as Record<string, number | string>)[field] = selectedValue || '%';
    this.settingsChange.emit(this.settings());
  }

  getSelectedOption(field: keyof PayoutSettings): VmsSelectOption {
    const value = this.settings()[field] || '%';
    return this.percentageOptions.find(opt => opt.id === value) || this.percentageOptions[0];
  }
}
