import { ChangeDetectorRef, Component, OnChanges, SimpleChanges, inject, input } from '@angular/core';

import { ApiService } from '../../../../shared/services/api.service';

interface TransactionInfo {
  label: string;
  value: string;
}

const PAYOUT_ORDER_FIELDS = [
  'trans_id', 'curr_code', 'amount', 'purpose', 'status', 'message',
  'reference_id', 'narration', 'customer_id', 'phonenumber',
  'acquirer_name', 'acqtxnid', 'transfer_type', 'merchant',
  'process_status', 'revert_notes', 'revert_at', 'createdAt', 'updatedAt'
];

@Component({
  selector: 'app-payout-dashboard-details',
  standalone: true,
  imports: [],
  templateUrl: './payout-dashboard-details.component.html',
  styleUrl: './payout-dashboard-details.component.scss'
})
export class PayoutDashboardDetailsComponent implements OnChanges {
  readonly transactionId = input<string | null>(null);

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  isLoading = true;
  notFound = false;
  transactionInfo: TransactionInfo[] = [];

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['transactionId']) return;

    const transactionId = this.transactionId();
    if (transactionId) {
      this.isLoading = true;
      this.notFound = false;
      this.lookupTransaction(transactionId);
    } else {
      this.isLoading = false;
      this.notFound = true;
    }
  }

  private lookupTransaction(transId: string): void {
    const trimmedId = transId.trim();
    const requestBody = {
      model: 'payout_order',
      filters: { trans_id: trimmedId },
      sortby: 'createdAt',
      page: 1,
      pagesize: 1,
      sortdirection: -1,
      fields: PAYOUT_ORDER_FIELDS
    };

    this.apiService.post('/base/filter', requestBody).subscribe({
      next: (res: any) => this.handleResponse(res, trimmedId),
      error: () => this.handleError(trimmedId)
    });
  }

  // Requests can resolve out of order (e.g. rapid keystrokes each triggering a lookup),
  // so ignore a response unless it matches the currently selected transactionId.
  private isStale(requestedId: string): boolean {
    return this.transactionId()?.trim() !== requestedId;
  }

  private handleResponse(response: any, requestedId: string): void {
    if (this.isStale(requestedId)) return;
    this.isLoading = false;
    const item = response?.data?.items?.[0];
    if (!item) {
      this.notFound = true;
      this.cdr.detectChanges();
      return;
    }
    this.notFound = false;
    this.transactionInfo = this.buildTransactionInfo(item);
    this.cdr.detectChanges();
  }

  private handleError(requestedId: string): void {
    if (this.isStale(requestedId)) return;
    this.isLoading = false;
    this.notFound = true;
    this.cdr.detectChanges();
  }

  private buildTransactionInfo(item: any): TransactionInfo[] {
    const currency = item.curr_code || '';
    const info: TransactionInfo[] = [
      { label: 'Transaction ID', value: item.trans_id || '-' },
      { label: 'Status', value: item.status || '-' },
      { label: 'Amount', value: item.amount ? `${currency} ${(item.amount / 100).toLocaleString('en-IN')}` : '-' },
      { label: 'Currency', value: currency || '-' },
      { label: 'Purpose', value: item.purpose || '-' },
      { label: 'Message', value: item.message || '-' },
      { label: 'Reference ID', value: item.reference_id || '-' },
      { label: 'Narration', value: item.narration || '-' },
      { label: 'Customer ID', value: item.customer_id || '-' },
      { label: 'Phone Number', value: item.phonenumber || '-' },
      { label: 'Acquirer', value: item.acquirer_name || '-' },
      { label: 'Acquirer Txn ID', value: item.acqtxnid || '-' },
      { label: 'Merchant', value: item.merchant?.name || '-' },
      { label: 'Transfer Mode', value: item.transfer_type?.mode || this.stringify(item.transfer_type) },
      { label: 'Process Status', value: item.process_status || '-' },
      { label: 'Created At', value: this.formatDate(item.createdAt) },
      { label: 'Updated At', value: this.formatDate(item.updatedAt) }
    ];

    if (item.revert_notes || item.revert_at) {
      info.push(
        { label: 'Revert Notes', value: item.revert_notes || '-' },
        { label: 'Reverted At', value: this.formatDate(item.revert_at) }
      );
    }

    return info;
  }

  private stringify(value: any): string {
    if (!value) return '-';
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value);
    } catch {
      return '-';
    }
  }

  private formatDate(val: any): string {
    if (!val) return '-';
    const date = new Date(val);
    if (isNaN(date.getTime())) return '-';
    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }
}
