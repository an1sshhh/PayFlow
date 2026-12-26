import { Component, OnInit, Input, SimpleChanges, OnChanges } from '@angular/core';
import { CommonModule } from '@angular/common';

interface CompareItem {
  _id: string;
}

@Component({
  selector: 'app-status',
  standalone: true,
  imports: [
    CommonModule
  ],
  templateUrl: './status.component.html',
  styleUrls: ['./status.component.scss']
})
export class StatusComponent implements OnInit, OnChanges { //NOSONAR
  @Input() status: any[] = [];
  @Input() currencySymbol: any[] = [];
  currency_code: any;
  orderStatus: string[] = [
    'CREATED',
    'INPROGRESS',
    'CAPTURED',
    'REFUNDED',
    'DROPED',
    'REFUND_PENDING',
    'PARTIAL_REFUNDED',
    'PENDING',
    'FAIL'
  ];



  ngOnInit(): void {
    if (this.status?.length) {
      this.sortStatus();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['status'] && this.status?.length) {
      this.sortStatus();
      this.currency_code = changes['currencySymbol'].currentValue;
    }
  }


  private sortStatus(): void {
    const mergedStatus = [];

    // Merge 'INPROGRESS' and 'PENDING'
    const inProgressEntry = this.status.find(stat => stat._id === 'INPROGRESS');
    const pendingEntry = this.status.find(stat => stat._id === 'PENDING');

    if (inProgressEntry || pendingEntry) {
      const combinedInProgress = {
        _id: 'INPROGRESS',
        count: (inProgressEntry?.count ?? 0) + (pendingEntry?.count ?? 0),
        amount: (inProgressEntry?.amount ?? 0) + (pendingEntry?.amount ?? 0)
      };
      mergedStatus.push(combinedInProgress);
    }

    // Merge 'REFUNDED' and 'REFUND_PENDING'
    const refundedEntry = this.status.find(stat => stat._id === 'REFUNDED');
    const refundPendingEntry = this.status.find(stat => stat._id === 'REFUND_PENDING');

    if (refundedEntry || refundPendingEntry) {
      const combinedRefunded = {
        _id: 'REFUNDED',
        count: (refundedEntry?.count ?? 0) + (refundPendingEntry?.count ?? 0),
        amount: (refundedEntry?.amount ?? 0) + (refundPendingEntry?.amount ?? 0)
      };
      mergedStatus.push(combinedRefunded);
    }

    // Add other statuses except merged ones
    this.status.forEach(stat => {
      if (!['INPROGRESS', 'PENDING', 'REFUNDED', 'REFUND_PENDING'].includes(stat._id)) {
        mergedStatus.push(stat);
      }
    });

    // Sort based on predefined order
    mergedStatus.sort((a, b) => {
      const indexA = this.orderStatus.indexOf(a._id);
      const indexB = this.orderStatus.indexOf(b._id);
      return indexA - indexB;
    });

    this.status = mergedStatus;
  }

}
