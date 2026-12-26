import { Component } from '@angular/core';

import { GenericScheduleComponent } from '../../shared-schedule/generic-schedule.component';

@Component({
  selector: 'app-recon-txn-compare-schedule',
  standalone: true,
  imports: [GenericScheduleComponent],
  template: `<app-generic-schedule reportType="recon-txn-compare" reportLabel="ENBD Recon Transaction Compare Report" [showCurrency]="false" [csvPdfOnly]="true"></app-generic-schedule>`
})
export class ReconTxnCompareScheduleComponent {}
