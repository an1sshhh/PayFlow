import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';

import { Router, RouterModule, ActivatedRoute, NavigationEnd } from '@angular/router';
import { Subject } from 'rxjs';
import { filter, takeUntil } from 'rxjs/operators';

import { PfTabsComponent } from '../../ui/data';
import { PfSelectOption } from '../../ui/forms';

// Services
import { REPORT_TABS, asReportTabs } from '../services/report-tabs';
import { ReportsApiService } from '../services/reports-api.service';

/** Lists every saved schedule, whatever the report (see all-schedules.component). */
const ALL_REPORTS: PfSelectOption = { id: 'all', itemName: 'All' };

@Component({
  selector: 'app-reports-server-schedule',
  standalone: true,
  imports: [RouterModule, PfTabsComponent],
  templateUrl: './schedule.component.html',
  styleUrls: ['./schedule.component.scss']
})
export class ReportsServerScheduleComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();

  private readonly reportsApiService = inject(ReportsApiService);
  private router = inject(Router);
  private route  = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);

  /** Only reportTypes that have schedule: true in reportServerConfigs */
  reportTypes: PfSelectOption[] = [];

  selectedReportType: PfSelectOption = { id: 'funnel', itemName: 'Funnel' };

  get reportTabs(): { label: string }[] {
    return this.reportTypes.map(r => ({ label: r.itemName }));
  }

  get reportTab(): number {
    return Math.max(0, this.reportTypes.findIndex(r => r.id === this.selectedReportType.id));
  }

  ngOnInit(): void {
    this.loadSchedulableReports();
    // Keep the tab on the page shown, e.g. after the browser's back/forward buttons.
    this.router.events
      .pipe(filter(e => e instanceof NavigationEnd), takeUntil(this.destroy$))
      .subscribe(() => this.syncSelectionWithRoute());
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private syncSelectionWithRoute(): void {
    const activeId = this.route.firstChild?.snapshot?.routeConfig?.path;
    const found = this.reportTypes.find(r => r.id === activeId);
    if (found) this.selectedReportType = found;
  }

  /** The first report the server lists, which need not be the first tab. */
  private firstReportId = 'funnel';

  /** The report pages first-time visitors land on: never "All", which is a list, not a report. */
  private get firstReport(): PfSelectOption | undefined {
    return this.reportTypes.find(r => r.id === this.firstReportId);
  }

  private loadSchedulableReports(): void {
    // GET /api/reports/config returns all active report-server-configs.
    // Filter to only those with schedule: true and a schedule page (a child route) to open.
    const pages = new Set(this.route.routeConfig?.children?.map(r => r.path));
    this.reportsApiService.getReportConfigs().subscribe({
      next: (res: any) => {
        const configs: any[] = res?.data || res || [];
        const schedulable = configs.filter((c: any) => (c.schedule === true || c.schedule === undefined) && pages.has(c.reportType));

        if (schedulable.length > 0) {
          this.reportTypes = [ALL_REPORTS, ...asReportTabs(schedulable.map((c: any) => ({
            id:       c.reportType,
            itemName: c.reportName || c.reportType
          })))];
          this.firstReportId = schedulable[0].reportType;
        } else {
          // Fallback — always show at minimum the ones we've implemented
          this.reportTypes = [ALL_REPORTS, ...REPORT_TABS];
        }

        // Navigate to saved or first
        const currentChild = this.route.firstChild;
        if (!currentChild) {
          const saved = localStorage.getItem('selectedScheduleReportType');
          const target = this.reportTypes.find(r => r.id === saved) || this.firstReport;
          if (target) {
            this.selectedReportType = target;
            setTimeout(() => this.navigateToReport(target.id as string), 0);
          }
        } else {
          const activeId = currentChild.snapshot?.routeConfig?.path;
          const found    = this.reportTypes.find(r => r.id === activeId);
          if (found) this.selectedReportType = found;
        }
        this.cdr.markForCheck();
      },
      error: () => {
        // Hard fallback
        this.reportTypes = [ALL_REPORTS, ...REPORT_TABS];
        const currentChild = this.route.firstChild;
        if (!currentChild) {
          setTimeout(() => this.navigateToReport('funnel'), 0);
        }
        this.cdr.markForCheck();
      }
    });
  }

  onReportTypeChange(value: PfSelectOption | string): void {
    const reportId = typeof value === 'string' ? value : value?.id as string;
    this.selectedReportType = this.reportTypes.find(r => r.id === reportId) || this.firstReport || ALL_REPORTS;
    localStorage.setItem('selectedScheduleReportType', reportId);
    this.navigateToReport(reportId);
  }

  private navigateToReport(reportType: string): void {
    this.router.navigate([reportType], { relativeTo: this.route });
  }
}
