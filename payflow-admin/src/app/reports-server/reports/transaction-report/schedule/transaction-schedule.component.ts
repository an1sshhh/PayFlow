import { Component } from '@angular/core';

import { GenericScheduleComponent } from '../../shared-schedule/generic-schedule.component';

@Component({
  selector: 'app-transaction-schedule',
  standalone: true,
  imports: [GenericScheduleComponent],
  template: `<app-generic-schedule reportType="transactions" reportLabel="Transactions Report" [showCurrency]="false" [csvOnly]="true"></app-generic-schedule>`
})
export class TransactionScheduleComponent {}
