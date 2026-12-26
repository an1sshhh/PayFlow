import { Component, OnInit, OnChanges, SimpleChanges, ChangeDetectorRef, input } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsTextAreaComponent } from '../../../../shared/components/forms-components/vms-text-area/vms-text-area.component';
import { VmsSpinnerComponent } from '../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [
    FormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsTextAreaComponent,
    VmsSpinnerComponent
],
  templateUrl: './profile.component.html',
  styleUrl: './profile.component.scss'
})
export class ProfileComponent implements OnInit, OnChanges {
  constructor(private readonly cdr: ChangeDetectorRef) { }
  readonly registrationData = input<any>(null);

  isLoading = false;
  ngOnInit() {
    this.isLoading = true;
    setTimeout(() => {
      this.updateFormValues();
      this.isLoading = false;
      this.cdr.detectChanges();
    }, 500); // Simulate async load
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['registrationData']) {
      this.isLoading = true;
      setTimeout(() => {
        this.updateFormValues();
        this.isLoading = false;
        this.cdr.detectChanges();
      }, 500);
    }
  }

  // Properties for ngModel binding
  addressValue = '';

  // Select options - Updated to match VmsSelectOption format
  monthlyTransactionOptions = [
    { id: '', itemName: 'Select...' },
    { id: '0-1', itemName: '0 - 1 Lakh' },
    { id: '1-5', itemName: '1 - 5 Lakh' },
    { id: '5-25', itemName: '5 - 25 Lakh' },
    { id: '25-1', itemName: '25 - 1 Crore' },
    { id: '1above', itemName: '1 Crore Above' }
  ];

  employeeOptions = [
    { id: '', itemName: 'Select...' },
    { id: '1-19', itemName: '1 - 19' },
    { id: '20-99', itemName: '20 - 99' },
    { id: '100-499', itemName: '100 - 499' },
    { id: '500-1999', itemName: '500 - 1999' },
    { id: '2000-4999', itemName: '2000 - 4999' },
    { id: '5000+', itemName: '5000+' }
  ];

  paymentGatewayOptions = [
    { id: '', itemName: 'Select...' },
    { id: 'A', itemName: 'Gateway A' },
    { id: 'B', itemName: 'Gateway B' }
  ];

  startupOptions = [
    { id: '', itemName: 'Select...' },
    { id: 'Y', itemName: 'Yes' },
    { id: 'N', itemName: 'No' }
  ];

  private updateFormValues() {
    if (this.registrationData()) {
      this.addressValue = this.getDisplayValue('address');
    }
  }

  /**
   * Get display value for a field with optional transformations
   */
  getDisplayValue(field: string, toUpperCase = false): string {
    const registrationData = this.registrationData();
    if (!registrationData) {
      return '';
    }

    let value = '';

    // Handle nested field access and fallback values
    switch (field) {
      case 'name':
        value = registrationData.name ||
          `${registrationData.fname || ''} ${registrationData.lname || ''}`.trim() ||
          '';
        break;
      case 'email_id':
        value = registrationData.email_id || registrationData.email || '';
        break;
      case 'phone_number':
        value = registrationData.phone_number || registrationData.phone || '';
        break;
      case 'monthly_transactions':
        value = registrationData.monthly_transactions || '';
        // Convert to display format
        const monthlyOption = this.monthlyTransactionOptions.find(opt => opt.id === value); // NOSONAR - Lexical declaration in case block needed for local scope
        return monthlyOption ? monthlyOption.itemName : (value || 'Not specified');
      case 'employees':
        value = registrationData.employees || '';
        // Convert to display format
        const employeeOption = this.employeeOptions.find(opt => opt.id === value); // NOSONAR - Lexical declaration in case block needed for local scope
        return employeeOption ? employeeOption.itemName : (value || 'Not specified');
      case 'current_gatewaye':
        value = registrationData.current_gatewaye || '';
        // Convert to display format
        const gatewayOption = this.paymentGatewayOptions.find(opt => opt.id === value); // NOSONAR - Lexical declaration in case block needed for local scope
        return gatewayOption ? gatewayOption.itemName : (value || 'Not specified');
      case 'isstartup':
        value = registrationData.isstartup || '';
        // Convert to display format
        const startupOption = this.startupOptions.find(opt => opt.id === value); // NOSONAR - Lexical declaration in case block needed for local scope
        return startupOption ? startupOption.itemName : (value || 'Not specified');
      default:
        value = registrationData[field] || '';
        break;
    }

    return toUpperCase ? value.toUpperCase() : value;
  }

  /**
   * Get country display value with proper handling of object/string
   */
  getCountryDisplayValue(): string {
    const registrationData = this.registrationData();
    if (!registrationData?.country) {
      return '';
    }

    const country = registrationData.country;
    return typeof country === 'object' ? (country.name || '') : country;
  }

  /**
   * Get country flag emoji
   */
  getCountryFlag(): string {
    const registrationData = this.registrationData();
    if (!registrationData?.country) {
      return '';
    }

    const country = registrationData.country;
    return typeof country === 'object' ? (country.emoji || '') : '';
  }

  /**
   * Get state display value with proper handling of object/string
   */
  getStateDisplayValue(): string {
    const registrationData = this.registrationData();
    if (!registrationData?.state) {
      return '';
    }

    const state = registrationData.state;
    return typeof state === 'object' ? (state.name || '') : state;
  }

  /**
   * Get city display value with proper handling of object/string
   */
  getCityDisplayValue(): string {
    const registrationData = this.registrationData();
    if (!registrationData?.city) {
      return '';
    }

    const city = registrationData.city;
    return typeof city === 'object' ? (city.name || '') : city;
  }
}

