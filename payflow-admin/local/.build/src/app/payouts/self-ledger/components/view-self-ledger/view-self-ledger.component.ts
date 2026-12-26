import { Component, Input } from '@angular/core';


interface SelfLedgerEntry {
  id: string;
  _id: string;
  admin_id?: string;
  username?: string;
  email?: string;
  recharge_amount?: number;
  redeem_amount?: number;
  acc_balance?: number;
  payment_type: string;
  payment_type_display?: string;
  payment_type_badge?: string;
  bank_txn_date?: string;
  merchant?: string;
  transferred_to?: string;
  createdAt?: string;
  created_at: string | null; // Changed from string | undefined to string | null
  transaction_id?: string;
  amount: number;
  balance: number;
  description: string;
  reference: string;
  status: boolean | string;
  currency_code: string;
  currency_symbol: string;
  transactionType: string; // Added missing property
  updated_at: string | null; // Added missing property
}

@Component({
  selector: 'app-view-self-ledger',
  imports: [],
  templateUrl: './view-self-ledger.component.html',
  styleUrl: './view-self-ledger.component.scss'
})
export class ViewSelfLedgerComponent {
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() entryData!: SelfLedgerEntry;

  formatBalance(balance: number): string {
    if (!balance) return 'N/A';
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 2
    }).format(balance);
  }

  formatDate(dateString: string): string {
    if (!dateString) return 'N/A';
    try {
      const date = new Date(dateString);
      return date.toLocaleDateString('en-IN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return dateString; // Return original if parsing fails
    }
  }
}