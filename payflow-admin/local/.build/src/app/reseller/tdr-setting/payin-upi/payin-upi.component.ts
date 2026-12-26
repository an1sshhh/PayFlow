import { Component, input, output } from '@angular/core';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { FormsModule } from '@angular/forms';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';


interface PayinSettings {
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
  field: keyof PayinSettings;
  type: 'number' | 'select';
  options?: VmsSelectOption[];
}

@Component({
  selector: 'app-payin-upi',
  imports: [VmsInputComponent, FormsModule, VmsSelectComponent],
  templateUrl: './payin-upi.component.html',
  styleUrls: ['./payin-upi.component.scss']
})
export class PayinUpiComponent {
  readonly settings = input<PayinSettings>({ above: 1, aboveCharge: 1, abovePercent: '%', below: 1, belowCharge: 1, belowPercent: '%', fixedFee: 1, gst: 1 });
  readonly settingsChange = output<PayinSettings>();

  percentageOptions: VmsSelectOption[] = [
    { id: '%', itemName: '% ' },
    { id: 'Fixed', itemName: 'Fixed' }
  ];

  mainFormFields: FormField[] = [
    { label: 'Above', field: 'above', type: 'number' },
    { label: 'Charge', field: 'aboveCharge', type: 'number' },
    { label: 'percent', field: 'abovePercent', type: 'select', options: this.percentageOptions },
    { label: 'Below', field: 'below', type: 'number' },
    { label: 'Charge', field: 'belowCharge', type: 'number' },
    { label: 'percent', field: 'belowPercent', type: 'select', options: this.percentageOptions },
    { label: 'Fixed Fees', field: 'fixedFee', type: 'number' },
    { label: 'GST %', field: 'gst', type: 'number' }
  ];

  onSettingChange(field: keyof PayinSettings, value: string | number): void {
    const numValue = parseFloat(value.toString()) || 0;
    (this.settings() as Record<string, number | string>)[field] = numValue;
    this.settingsChange.emit(this.settings());
  }

  onPercentageChange(field: keyof PayinSettings, value: VmsSelectOption | VmsSelectOption[]): void {
    const selectedValue = Array.isArray(value) ? value[0]?.id : value?.id;
    (this.settings() as Record<string, number | string>)[field] = selectedValue || '%';
    this.settingsChange.emit(this.settings());
  }

  getSelectedOption(field: keyof PayinSettings): VmsSelectOption {
    const value = this.settings()[field] || '%';
    return this.percentageOptions.find(opt => opt.id === value) || this.percentageOptions[0];
  }
}
