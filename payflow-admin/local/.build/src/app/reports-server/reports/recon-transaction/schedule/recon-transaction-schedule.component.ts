import { Component } from '@angular/core';

import { GenericScheduleComponent } from '../../shared-schedule/generic-schedule.component';

@Component({
  selector: 'app-recon-transaction-schedule',
  standalone: true,
  imports: [GenericScheduleComponent],
  template: `<app-generic-schedule reportType="recon-transaction" reportLabel="Recon Transaction Report" [showCurrency]="false" [csvOnly]="true"></app-generic-schedule>`
})
export class ReconTransactionScheduleComponent {}
