import { Component, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input, output } from '@angular/core';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

@Component({
  selector: 'app-payin-net-banking',
  imports: [VmsInputComponent, FormsModule, VmsSpinnerComponent],
  templateUrl: './payin-net-banking.component.html',
  styleUrls: ['./payin-net-banking.component.scss']
})
export class PayinNetBankingComponent implements OnInit, OnChanges {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  readonly settings = input<any>({ banks: [], selectedBank: null });
  readonly settingsChange = output<any>();

  availableBanks: any[] = [];
  isLoading: boolean = true;

  ngOnInit() {
    this.loadAvailableBanks();
  }

  ngOnChanges(changes: SimpleChanges) {
    const settings = this.settings();
    if (changes['settings'] && settings) {
      // Ensure we have a proper structure
      if (!settings.banks) {
        settings.banks = [];
      }
    }
  }

  loadAvailableBanks() {
    // Load banks from server-side configuration
    this.apiService.get(`${environment.apiUrl}/reseller/reseller/byid`).subscribe({
      next: (config: any) => {
        if (config.config?.banks?.methods) {
          this.availableBanks = Object.keys(config.config.banks.methods).map(key => ({
            key: key,
            name: config.config.banks.methods[key].name,
            percentfees: config.config.banks.methods[key].percentfees || 0,
            fixedfees: config.config.banks.methods[key].fixedfees || 0,
            gst: config.config.banks.methods[key].gst || 0
          }));

          // Initialize banks if not already set
          const settings = this.settings();
          if (!settings.banks || settings.banks.length === 0) {
            settings.banks = [...this.availableBanks];
          } else {
            // Merge existing settings with available banks
            this.availableBanks.forEach(bank => {
              const existingBank = this.settings().banks.find((b: any) => b.key === bank.key);
              if (!existingBank) {
                this.settings().banks.push(bank);
              }
            });
          }

          if (settings.banks.length > 0 && !settings.selectedBank) {
            settings.selectedBank = settings.banks[0].key;
          }

          this.isLoading = false;
          this.emitChanges();
          this.cdr.detectChanges();
        }
      },
      error: (error) => {
        console.error('Error loading bank configuration:', error);
        // Fallback to existing data if API fails
        const settings = this.settings();
        if (settings.banks && settings.banks.length > 0) {
          this.availableBanks = [...settings.banks];
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  onBankSettingChange(bankKey: string, field: string, value: any) {
    const bank = this.settings().banks.find((b: any) => b.key === bankKey);
    if (bank) {
      bank[field] = parseFloat(value) || 0;
      this.emitChanges();
    }
  }

  trackByBankKey(index: number, bank: any): string {
    return bank.key;
  }

  private emitChanges() {
    this.settingsChange.emit(this.settings());
  }
}
