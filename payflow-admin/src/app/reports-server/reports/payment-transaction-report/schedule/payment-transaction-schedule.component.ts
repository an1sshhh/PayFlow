import { Component } from '@angular/core';
import { GenericScheduleComponent } from '../../shared-schedule/generic-schedule.component';

@Component({
  selector: 'app-payment-transaction-schedule',
  standalone: true,
  imports: [GenericScheduleComponent],
  template: `<app-generic-schedule reportType="payment-transactions" reportLabel="Payment Transaction Report" [showCurrency]="false" defaultFormat="excel" templateReportType="payment-transactions" [multiMerchant]="true"></app-generic-schedule>`
})
export class PaymentTransactionScheduleComponent {}
