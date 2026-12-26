import { Component, Input, OnInit, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { VmsSpinnerComponent } from '../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

interface LedgerEntry {
  id: string;
  _id: string;
  merchantId: string;
  merchant_name?: string;
  merchant?: string;
  transactionType: string;
  transaction_id?: string;
  amount: number;
  balanceAmount: number;
  description: string;
  reference: string;
  status: boolean | string;
  payment_type: string;
  created_at: string | null;
  updated_at: string | null;
  message?: string;
  trans_id:string;
  paymentMode: string;
}

@Component({
  selector: 'app-view-merchant-ledger',
  standalone: true,
  imports: [CommonModule, VmsSpinnerComponent],
  templateUrl: './view-merchant-ledger.component.html',
  styleUrl: './view-merchant-ledger.component.scss'
})
export class ViewMerchantLedgerComponent implements OnInit {
  readonly entryId = input<string>();
  readonly entry = input<LedgerEntry>();
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() selectedEntry?: LedgerEntry;
  readonly isEditMode = input<boolean>(false);

  readonly onSave = output<any>(); //NOSONAR
  readonly onCancel = output<void>(); //NOSONAR
  isLoading: boolean = false;
  ngOnInit() {
    this.isLoading = true;
    // Use entry or se
    // lectedEntry, whichever is provided
    console.log("selected+++++ ", this.selectedEntry)
    const entry = this.entry();
    if (entry && !this.selectedEntry) {
      this.selectedEntry = entry;
    }
    this.isLoading = false;
  }

  save() {
    this.onSave.emit(this.selectedEntry);
  }

  cancel() {
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }
}