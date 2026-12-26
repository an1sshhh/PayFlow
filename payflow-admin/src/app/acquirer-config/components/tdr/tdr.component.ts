import { Component, OnInit, OnChanges, SimpleChanges, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { VmsTabsComponent } from '../../../shared/components/layout-components/vms-tabs/vms-tabs.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsCardComponent } from '../../../shared/components/layout-components/vms-card/vms-card.component';

interface TdrService {
  selected: boolean;
  methods?: { [key: string]: any };
  percentfees?: number;
  fixedfees?: number;
  gst?: number;
  above?: number;
  abovecharge?: number;
  abovetype?: string;
  below?: number;
  belowcharge?: number;
  belowtype?: string;
}

interface CustomerData {
  services: {
    creditcards: TdrService;
    debitcards: TdrService;
    upis: TdrService;
    wallets: TdrService;
    banks: TdrService;
    [key: string]: TdrService;
  };
  [key: string]: any;
}

@Component({
  selector: 'app-tdr',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsTabsComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsCardComponent
  ],
  templateUrl: './tdr.component.html',
  styleUrl: './tdr.component.scss'
})
export class TdrComponent implements OnInit, OnChanges {
  readonly customer = input<CustomerData | null>(null);

  activeTabIndex = 0;
  availableServices: Array<{ label: string, key: string, icon: string }> = [];

  // Options for select dropdowns
  chargeTypeOptions: VmsSelectOption[] = [
    { id: 'percent', itemName: '%' },
    { id: 'fixed', itemName: 'Fixed' }
  ];

  ngOnInit(): void {

    this.updateAvailableServices();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['customer']?.currentValue) {
      this.updateAvailableServices();
    }
  }

  private updateAvailableServices(): void {
    if (!this.customer()?.services) return;

    this.availableServices = [];

    const serviceMapping = [
      { key: 'creditcards', label: 'Credit Cards', icon: '💳' },
      { key: 'debitcards', label: 'Debit Cards', icon: '💳' },
      { key: 'upis', label: 'UPI', icon: '📱' },
      { key: 'wallets', label: 'Wallets', icon: '👛' },
      { key: 'banks', label: 'Net Banking', icon: '🏦' }
    ];

    serviceMapping.forEach(service => {
      if (this.customer()?.services[service.key]?.selected) {
        this.availableServices.push(service);
      }
    });

    // Reset active tab if current tab is not available
    if (this.activeTabIndex >= this.availableServices.length) {
      this.activeTabIndex = 0;
    }
  }

  get currentService(): TdrService | null {
    const customer = this.customer();
    if (!customer?.services || this.availableServices.length === 0) return null;
    const currentServiceKey = this.availableServices[this.activeTabIndex]?.key;
    return currentServiceKey ? customer.services[currentServiceKey] : null;
  }

  get currentServiceKey(): string {
    return this.availableServices[this.activeTabIndex]?.key || '';
  }

  get tabsList() {
    return this.availableServices.map(service => ({ label: service.label }));
  }

  // Helper methods for form data binding - Updated to accept string | number
  updatePercentFees(value: string | number): void {
    if (this.currentService) {
      this.currentService.percentfees = typeof value === 'string' ? parseFloat(value) || 0 : value;
    }
  }

  updateFixedFees(value: string | number): void {
    if (this.currentService) {
      this.currentService.fixedfees = typeof value === 'string' ? parseFloat(value) || 0 : value;
    }
  }

  updateGst(value: string | number): void {
    if (this.currentService) {
      this.currentService.gst = typeof value === 'string' ? parseFloat(value) || 0 : value;
    }
  }

  updateAbove(value: string | number): void {
    if (this.currentService) {
      this.currentService.above = typeof value === 'string' ? parseFloat(value) || 0 : value;
    }
  }

  updateAboveCharge(value: string | number): void {
    if (this.currentService) {
      this.currentService.abovecharge = typeof value === 'string' ? parseFloat(value) || 0 : value;
    }
  }

  updateAboveType(value: any): void {
    if (this.currentService && value?.id) {
      this.currentService.abovetype = value.id;
    }
  }

  updateBelow(value: string | number): void {
    if (this.currentService) {
      this.currentService.below = typeof value === 'string' ? parseFloat(value) || 0 : value;
    }
  }

  updateBelowCharge(value: string | number): void {
    if (this.currentService) {
      this.currentService.belowcharge = typeof value === 'string' ? parseFloat(value) || 0 : value;
    }
  }

  updateBelowType(value: any): void {
    if (this.currentService && value?.id) {
      this.currentService.belowtype = value.id;
    }
  }

  // Method to update wallet method values - Updated to accept string | number
  updateWalletMethod(methodKey: string, field: string, value: any): void {
    const customer = this.customer();
    if (!customer?.services.wallets.methods || !customer.services.wallets.methods[methodKey]) return; // NOSONAR 

    if (field === 'abovetype' || field === 'belowtype') {
      customer.services.wallets.methods[methodKey][field] = value?.id || value;
    } else {
      const numValue = typeof value === 'string' ? parseFloat(value) || 0 : value;
      customer.services.wallets.methods[methodKey][field] = numValue;
    }
  }

  // Method to update bank business type values - Updated to accept string | number
  updateBankBusinessType(bankKey: string, businessTypeKey: string, value: string | number): void {
    const customer = this.customer();
    if (!customer?.services.banks.methods || !customer.services.banks.methods[bankKey]) return; // NOSONAR

    if (customer.services.banks.methods[bankKey].businesstypes?.[businessTypeKey]) {
      const numValue = typeof value === 'string' ? parseFloat(value) || 0 : value;
      customer.services.banks.methods[bankKey].businesstypes[businessTypeKey].value = numValue;
    }
  }

  // Method to update bank fixed fees and GST - Updated to accept string | number
  updateBankMethod(bankKey: string, field: string, value: string | number): void {
    const customer = this.customer();
    if (!customer?.services.banks.methods || !customer.services.banks.methods[bankKey]) return; // NOSONAR

    const numValue = typeof value === 'string' ? parseFloat(value) || 0 : value;
    customer.services.banks.methods[bankKey][field] = numValue;
  }

  // Helper method to get object keys for iteration
  getObjectKeys(obj: any): string[] {
    return obj ? Object.keys(obj) : [];
  }

  // Helper method to get selected type for display
  getSelectedTypeForDisplay(type: string): VmsSelectOption {
    return this.chargeTypeOptions.find(option => option.id === type) || this.chargeTypeOptions[0];
  }

  // Helper method to safely get wallet/bank methods
  getWalletMethods(): string[] {
    return this.currentService?.methods ? Object.keys(this.currentService.methods) : [];
  }

  getBankMethods(): string[] {
    return this.currentService?.methods ? Object.keys(this.currentService.methods) : [];
  }

  // Helper methods for safe property access
  getWalletMethodProperty(methodKey: string, property: string): any {
    return this.currentService?.methods?.[methodKey]?.[property];
  }

  getBankMethodProperty(bankKey: string, property: string): any {
    return this.currentService?.methods?.[bankKey]?.[property];
  }

  getBankBusinessTypes(bankKey: string): string[] {
    return this.currentService?.methods?.[bankKey]?.businesstypes ?
      Object.keys(this.currentService.methods[bankKey].businesstypes) : [];
  }

  getBankBusinessTypeProperty(bankKey: string, businessTypeKey: string, property: string): any {
    return this.currentService?.methods?.[bankKey]?.businesstypes?.[businessTypeKey]?.[property];
  }
}