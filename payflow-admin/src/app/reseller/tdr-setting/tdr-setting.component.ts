import { Component, OnInit, ChangeDetectorRef, input, output } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsTabsComponent } from '../../shared/components/layout-components/vms-tabs/vms-tabs.component';
import { PayinCreditCardComponent } from './payin-credit-card/payin-credit-card.component';
import { PayinDebitCardComponent } from './payin-debit-card/payin-debit-card.component';
import { PayinNetBankingComponent } from './payin-net-banking/payin-net-banking.component';
import { PayinUpiComponent } from './payin-upi/payin-upi.component';
import { PayinWalletComponent } from './payin-wallet/payin-wallet.component';
import { PayoutNetbankingComponent } from './payout-netbanking/payout-netbanking.component';
import { PayoutUpiComponent } from './payout-upi/payout-upi.component';
import { PayoutWalletComponent } from './payout-wallet/payout-wallet.component';
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';

@Component({
  selector: 'app-tdr-setting',
  imports: [FormsModule, VmsTabsComponent, PayinCreditCardComponent, PayinDebitCardComponent, PayinNetBankingComponent, PayinUpiComponent, PayinWalletComponent, PayoutNetbankingComponent, PayoutUpiComponent, PayoutWalletComponent],
  templateUrl: './tdr-setting.component.html',
  styleUrl: './tdr-setting.component.scss'
})
export class TdrSettingComponent implements OnInit {
  private readonly apiService: ApiService;
  private readonly cdr: ChangeDetectorRef;

  readonly initialSettings = input<any>({});
  readonly tdrSettingsChange = output<any>();

  constructor(apiService: ApiService, cdr: ChangeDetectorRef) {
    this.apiService = apiService;
    this.cdr = cdr;
  }

  ngOnInit() {
    this.loadDefaultConfig();
    this.actipayflowinTabIndex = 1;
    this.activeTabIndex = 1;
  }
  PayinTabsList = [
    { label: 'PAY-IN', isLabel: true },
    { label: 'Credit Card' },
    { label: 'Debit Card' },
    { label: 'UPI' },
    { label: 'Wallet' },
    { label: 'Net Banking' },
    
  ];

  PayoutTabsList = [
    { label: 'PAY-OUT', isLabel: true },
    { label: 'UPI' },
    { label: 'Wallet' },
    { label: 'Net Banking' }
  ];
  tabTypes = [
    'creditcard',
    'debitcard',
    'upi',
    'wallet',
    'netbanking',
    'payout_upi',
    'payout_wallet',
    'payout_netbanking'
  ];
  activeTabIndex = 0;
  actipayflowinTabIndex = 1;
  actipayflowoutTabIndex = 0;
  tdrSettings: { [key: string]: any } = {
    creditcard: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    debitcard: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    upi: {
      above: 0,
      aboveCharge: 0,
      abovePercent: '%',
      below: 0,
      belowCharge: 0,
      belowPercent: '%',
      fixedFee: 0,
      gst: 0
    },
    wallet: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    netbanking: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    payoutUpi: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    payoutWallet: { percentage: 0, fixedFee: 0, taxPercentage: 0 },
    payoutNetbanking: { percentage: 0, fixedFee: 0, taxPercentage: 0 }
  };

  services: any = {};
  payoutServices: any = {};

  loadDefaultConfig() {
    // Load default configuration from server
    this.apiService.get(`${environment.apiUrl}/reseller/byid`).subscribe({
      next: (response: any) => {
        if (response.config) {
          this.services = response.config;
          this.payoutServices = response.payout_config || {};
        }
        this.emitTdrSettings();
      },
      error: (error) => {
        console.error('Error loading TDR configuration:', error);
        // Initialize with default structure if API fails
        this.initializeDefaultStructure();
        this.emitTdrSettings();
      }
    });
  }

  private initializeDefaultStructure() {
    this.services = {
      creditcards: { selected: true, percentfees: 1, fixedfees: 1, gst: 1 },
      debitcards: { selected: true, percentfees: 1, fixedfees: 1, gst: 1 },
      upis: { selected: true, fixedfees: 1, gst: 1, above: 1, abovecharge: 1, abovetype: 'percent', below: 1, belowcharge: 1, belowtype: 'percent' },
      banks: { selected: true, methods: {} },
      wallets: { selected: true, methods: {} }
    };
    this.payoutServices = {
      upis: { selected: true },
      banks: { selected: true },
      wallets: { selected: true, methods: {} }
    };
  }

  onTdrSettingChange(paymentMethod: string, settings: any) {
    this.tdrSettings[paymentMethod] = { ...settings };
    this.updateServicesFromTdrSettings();
    this.emitTdrSettings();
  }

  private updateServicesFromTdrSettings() {
    // Update services and payout_services based on tdrSettings to match backend structure
    
    // Update wallet services
    if (this.services.wallets?.methods && this.tdrSettings['wallet']) {
      Object.keys(this.services.wallets.methods).forEach(key => {
        this.services.wallets.methods[key] = {
          ...this.services.wallets.methods[key],
          fixedfees: this.tdrSettings['wallet'].fixedFee || 1,
          gst: this.tdrSettings['wallet'].taxPercentage || 1,
          above: this.tdrSettings['wallet'].above || 1,
          abovecharge: this.tdrSettings['wallet'].aboveCharge || 1,
          below: this.tdrSettings['wallet'].below || 1,
          belowcharge: this.tdrSettings['wallet'].belowCharge || 1
        };
      });
    }
    
    // Update net banking services
    if (this.services.banks?.methods && this.tdrSettings['netbanking']) {
      Object.keys(this.services.banks.methods).forEach(key => {
        this.services.banks.methods[key] = {
          ...this.services.banks.methods[key],
          percentfees: this.tdrSettings['netbanking'].percentage || 1,
          fixedfees: this.tdrSettings['netbanking'].fixedFee || 1,
          gst: this.tdrSettings['netbanking'].taxPercentage || 1
        };
      });
    }

    // Update credit card services
    if (this.services.creditcards && this.tdrSettings['creditcard']) {
      this.services.creditcards = {
        ...this.services.creditcards,
        percentfees: this.tdrSettings['creditcard'].percentage || 1,
        fixedfees: this.tdrSettings['creditcard'].fixedFee || 1,
        gst: this.tdrSettings['creditcard'].taxPercentage || 1
      };
    }

    // Update debit card services
    if (this.services.debitcards && this.tdrSettings['debitcard']) {
      this.services.debitcards = {
        ...this.services.debitcards,
        percentfees: this.tdrSettings['debitcard'].percentage || 1,
        fixedfees: this.tdrSettings['debitcard'].fixedFee || 1,
        gst: this.tdrSettings['debitcard'].taxPercentage || 1
      };
    }

    // Update UPI services
    if (this.services.upis && this.tdrSettings['upi']) {
      this.services.upis = {
        ...this.services.upis,
        above: this.tdrSettings['upi'].above || 1,
        abovecharge: this.tdrSettings['upi'].aboveCharge || 1,
        below: this.tdrSettings['upi'].below || 1,
        belowcharge: this.tdrSettings['upi'].belowCharge || 1,
        fixedfees: this.tdrSettings['upi'].fixedFee || 1,
        gst: this.tdrSettings['upi'].gst || 1
      };
    }

    // Update payout services
    if (this.payoutServices.wallets?.methods && this.tdrSettings['payoutWallet']) {
      Object.keys(this.payoutServices.wallets.methods).forEach(key => {
        this.payoutServices.wallets.methods[key] = {
          ...this.payoutServices.wallets.methods[key],
          percentfees: this.tdrSettings['payoutWallet'].percentage || 1,
          fixedfees: this.tdrSettings['payoutWallet'].fixedFee || 1,
          gst: this.tdrSettings['payoutWallet'].taxPercentage || 1
        };
      });
    }

  }

  private emitTdrSettings() {
    const tdrData = {
      services: this.services,
      payout_services: this.payoutServices,
      tdrSettings: this.tdrSettings
    };

    this.tdrSettingsChange.emit(tdrData);
  }
  onTabChange(index: number) {
    // Prevent clicking on label tabs
    if (this.PayinTabsList[index] && this.PayinTabsList[index].isLabel) return; // NOSONAR
    
    this.actipayflowinTabIndex = index;
    this.actipayflowoutTabIndex = 0; // Reset to first tab (PAY-OUT label)
    this.updateActiveTabIndex();
  }

  onPayoutTabChange(index: number) {
    // Prevent clicking on label tabs
    if (this.PayoutTabsList[index] && this.PayoutTabsList[index].isLabel) return; // NOSONAR
    
    this.actipayflowoutTabIndex = index;
    this.actipayflowinTabIndex = 0; // Reset to first tab (PAY-IN label)
    this.updateActiveTabIndex();
  }

  private updateActiveTabIndex() {
    // Calculate the global active tab index for content display
    if (this.actipayflowinTabIndex > 0) {
      this.activeTabIndex = this.actipayflowinTabIndex;
    } else if (this.actipayflowoutTabIndex > 0) {
      // Map payout tab indices to global indices
      // PayoutTabsList: [PAY-OUT(0), UPI(1), Wallet(2), Net Banking(3)]
      // Global indices: UPI(7), Wallet(8), Net Banking(9)
      this.activeTabIndex = this.actipayflowoutTabIndex + 6;
    } else {
      this.activeTabIndex = 1; // Default to first payin tab
    }
  }
}
