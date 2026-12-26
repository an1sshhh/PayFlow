import { Component } from '@angular/core';

import { GenericScheduleComponent } from '../../shared-schedule/generic-schedule.component';

@Component({
  selector: 'app-summary-report-schedule',
  standalone: true,
  imports: [GenericScheduleComponent],
  template: `<app-generic-schedule reportType="summary" reportLabel="Summary Report" [pdfOnly]="true"></app-generic-schedule>`
})
export class SummaryReportScheduleComponent {}
