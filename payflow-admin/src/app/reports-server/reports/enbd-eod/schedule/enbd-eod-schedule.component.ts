import { Component } from '@angular/core';

import { GenericScheduleComponent } from '../../shared-schedule/generic-schedule.component';

@Component({
  selector: 'app-enbd-eod-schedule',
  standalone: true,
  imports: [GenericScheduleComponent],
  template: `<app-generic-schedule reportType="enbd-eod" reportLabel="ENBD EOD Report" [showCurrency]="false" [pdfOnly]="true" [requireMerchant]="false"></app-generic-schedule>`
})
export class EnbdEodScheduleComponent {}
