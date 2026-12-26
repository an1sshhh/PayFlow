
import { Component, Input } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';

@Component({
  selector: 'app-other',
  imports: [FormsModule, VmsSelectComponent, VmsInputComponent],
  templateUrl: './other.component.html',
  styleUrl: './other.component.scss'
})
export class OtherComponent {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() customer: any;

  settlementCycleOptions: VmsSelectOption[] = [];

  settlementTypeOptions: VmsSelectOption[] = [
    { id: 'net_settlement', itemName: 'Net Settlement' },
    { id: 'gross_settlement', itemName: 'Gross Settlement' }
  ];
  ngOnInit() {   //NOSONAR
    // Generate settlement cycle options similar to your old counter method
    this.generateSettlementCycleOptions();

    // Set default value if not already set
    if (!this.customer?.settlement_cycle) {
      this.customer = { ...this.customer, settlement_cycle: 1 }; // Default to T+1
    }
  }

  private generateSettlementCycleOptions() {
    this.settlementCycleOptions = [];

    // Generate T+1 to T+30 options (or adjust the number as needed)
    for (let i = 1; i <= 30; i++) {
      this.settlementCycleOptions.push({
        id: i,
        itemName: `T+${i}`
      });
    }
  }
  counter(i: number) {
    return new Array(i);
  }

}
