import { Component } from '@angular/core';

import { GenericScheduleComponent } from '../../shared-schedule/generic-schedule.component';

@Component({
  selector: 'app-order-transaction-schedule',
  standalone: true,
  imports: [GenericScheduleComponent],
  template: `<app-generic-schedule reportType="order-transaction" reportLabel="Order Transaction Report" [showCurrency]="false" [csvOnly]="true"></app-generic-schedule>`
})
export class OrderTransactionScheduleComponent {}
