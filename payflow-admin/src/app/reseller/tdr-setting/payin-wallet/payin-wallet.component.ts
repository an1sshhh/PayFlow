
import { Component, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

@Component({
  selector: 'app-payin-wallet',
  imports: [VmsInputComponent, FormsModule, VmsSelectComponent, VmsSpinnerComponent],
  templateUrl: './payin-wallet.component.html',
  styleUrls: ['./payin-wallet.component.scss']
})
export class PayinWalletComponent implements OnInit, OnChanges {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly settings = input<any>({
    above: 0,
    aboveCharge: 0,
    abovePercent: '%',
    below: 0,
    belowCharge: 0,
    belowPercent: '%',
    fixedFee: 0,
    taxPercentage: 0,
    methods: []
});
  readonly settingsChange = output<any>();

  availableWallets: any[] = [];
  isLoading: boolean = true;

  percentageOptions = [
    { id: '%', itemName: '%' },
    { id: 'Fixed', itemName: 'Fixed' }
  ];

  ngOnInit() {
    this.loadAvailableWallets();
  }

  ngOnChanges(changes: SimpleChanges) {
    const settings = this.settings();
    if (changes['settings'] && settings) {
      // Ensure we have proper structure
      if (!settings.methods) {
        settings.methods = [];
      }
    }
  }

  loadAvailableWallets() {
    this.apiService.get(`${environment.apiUrl}/reseller/reseller/byid`).subscribe({
      next: (config: any) => {
        if (config.config?.wallets?.methods) {
          this.availableWallets = Object.keys(config.config.wallets.methods).map(key => {
            const walletConfig = config.config.wallets.methods[key];
            return {
              key: key,
              name: walletConfig.name,
              above: walletConfig.above || 0,
              abovecharge: walletConfig.abovecharge || 0,
              abovetype: walletConfig.abovetype || '%',
              below: walletConfig.below || 0,
              belowcharge: walletConfig.belowcharge || 0,
              belowtype: walletConfig.belowtype || '%',
              fixedfees: walletConfig.fixedfees || 0,
              gst: walletConfig.gst || 0
            };
          });

          // Initialize wallet methods if not already set
          const settings = this.settings();
          if (!settings.methods || settings.methods.length === 0) {
            settings.methods = [...this.availableWallets];
          } else {
            // Merge existing settings with available wallets
            this.availableWallets.forEach(wallet => {
              const existingWallet = this.settings().methods.find((w: any) => w.key === wallet.key);
              if (!existingWallet) {
                this.settings().methods.push(wallet);
              }
            });
          }

          this.isLoading = false;
          this.emitChanges();
          this.cdr.detectChanges();
        }
      },
      error: (error) => {
        console.error('Error loading wallet configuration:', error);
        const settings = this.settings();
        if (settings.methods && settings.methods.length > 0) {
          this.availableWallets = [...settings.methods];
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  onWalletSettingChange(walletKey: string, field: string, value: any) {
    const walletMethod = this.settings().methods.find((w: any) => w.key === walletKey);
    if (walletMethod) {
      if (field.includes('type')) {
        walletMethod[field] = value;
      } else {
        walletMethod[field] = parseFloat(value) || 0;
      }
      this.emitChanges();
    }
  }

  onPercentageChange(walletKey: string, field: string, selectedOption: any) {
    const walletMethod = this.settings().methods.find((w: any) => w.key === walletKey);
    if (walletMethod && selectedOption) {
      walletMethod[field] = selectedOption.id;
      this.emitChanges();
    }
  }

  getSelectedAboveType(walletKey: string) {
    const walletMethod = this.availableWallets.find(w => w.key === walletKey)?.methods?.[0];
    return this.percentageOptions.find(opt => opt.id === walletMethod?.abovetype) || this.percentageOptions[0];
  }

  getSelectedBelowType(walletKey: string) {
    const walletMethod = this.availableWallets.find(w => w.key === walletKey)?.methods?.[0];
    return this.percentageOptions.find(opt => opt.id === walletMethod?.belowtype) || this.percentageOptions[0];
  }

  trackByWalletKey(index: number, wallet: any): string {
    return wallet.key;
  }

  private emitChanges() {
    this.settingsChange.emit(this.settings());
  }
}
