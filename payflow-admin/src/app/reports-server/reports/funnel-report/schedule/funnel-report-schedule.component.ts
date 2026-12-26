import { Component } from '@angular/core';

import { GenericScheduleComponent } from '../../shared-schedule/generic-schedule.component';

@Component({
  selector: 'app-funnel-report-schedule',
  standalone: true,
  imports: [GenericScheduleComponent],
  template: `<app-generic-schedule reportType="funnel" reportLabel="Funnel Report" [pdfOnly]="true"></app-generic-schedule>`
})
export class FunnelReportScheduleComponent {}
