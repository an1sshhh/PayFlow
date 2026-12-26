import { Component, Input, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, output } from '@angular/core';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

@Component({
  selector: 'app-payout-netbanking',
  imports: [VmsInputComponent, FormsModule, VmsSpinnerComponent],
  templateUrl: './payout-netbanking.component.html',
  styleUrls: ['./payout-netbanking.component.scss']
})
export class PayoutNetbankingComponent implements OnInit, OnChanges {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() settings: any = { 
    percentfees: 0, 
    fixedfees: 0, 
    gst: 0 
  };
  readonly settingsChange = output<any>();

  isLoading: boolean = true;

  ngOnInit() {
    this.loadPayoutConfig();
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['settings'] && this.settings) {
      // Ensure we have proper structure with default values
      this.settings = {
        percentfees: this.settings.percentfees || 0,
        fixedfees: this.settings.fixedfees || 0,
        gst: this.settings.gst || 0
      };
    }
  }

  loadPayoutConfig() {
    this.apiService.get(`${environment.apiUrl}/reseller/reseller/byid`).subscribe({
      next: (config: any) => {
        if (config.payout_config?.banks) {
          if (!this.settings.percentfees && !this.settings.fixedfees && !this.settings.gst) {
            this.settings = {
              percentfees: config.payout_config.banks.percentfees || 0,
              fixedfees: config.payout_config.banks.fixedfees || 0,
              gst: config.payout_config.banks.gst || 0
            };
          }
        }
        this.isLoading = false;
        this.emitChanges();
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading payout netbanking configuration:', error);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  onSettingChange(field: string, value: any) {
    this.settings[field] = parseFloat(value) || 0;
    this.emitChanges();
  }

  private emitChanges() {
    this.settingsChange.emit(this.settings);
  }
}
