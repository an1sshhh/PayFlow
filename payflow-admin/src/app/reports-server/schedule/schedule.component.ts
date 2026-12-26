import { Component, OnDestroy, OnInit, inject } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Router, RouterModule, ActivatedRoute, NavigationEnd } from '@angular/router';
import { Subject } from 'rxjs';
import { filter, takeUntil } from 'rxjs/operators';

// VMS Components
import { VmsSelectComponent, VmsSelectOption } from '../../shared/components/forms-components/vms-select/vms-select.component';

// Services
import { ReportsApiService } from '../services/reports-api.service';

/** Lists every saved schedule, whatever the report (see all-schedules.component). */
const ALL_REPORTS: VmsSelectOption = { id: 'all', itemName: 'All' };

@Component({
  selector: 'app-reports-server-schedule',
  standalone: true,
  imports: [FormsModule, RouterModule, VmsSelectComponent],
  templateUrl: './schedule.component.html',
  styleUrls: ['./schedule.component.scss']
})
export class ReportsServerScheduleComponent implements OnInit, OnDestroy {
  private readonly destroy$ = new Subject<void>();

  private readonly reportsApiService = inject(ReportsApiService);
  private router = inject(Router);
  private route  = inject(ActivatedRoute);

  /** Only reportTypes that have schedule: true in reportServerConfigs */
  reportTypes: VmsSelectOption[] = [];

  selectedReportType: VmsSelectOption = { id: 'funnel', itemName: 'Funnel Report' };

  ngOnInit(): void {
    this.loadSchedulableReports();
    // Keep the dropdown on the page shown, e.g. after the browser's back/forward buttons.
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

  /** The report pages first-time visitors land on: never "All", which is a list, not a report. */
  private get firstReport(): VmsSelectOption | undefined {
    return this.reportTypes.find(r => r.id !== ALL_REPORTS.id);
  }

  private loadSchedulableReports(): void {
    // GET /api/reports/config returns all active report-server-configs.
    // Filter to only those with schedule: true.
    this.reportsApiService.getReportConfigs().subscribe({
      next: (res: any) => {
        const configs: any[] = res?.data || res || [];
        const schedulable = configs.filter((c: any) => c.schedule === true || c.schedule === undefined);

        if (schedulable.length > 0) {
          this.reportTypes = [ALL_REPORTS, ...schedulable.map((c: any) => ({
            id:       c.reportType,
            itemName: c.reportName || c.reportType
          }))];
        } else {
          // Fallback — always show at minimum the ones we've implemented
          this.reportTypes = [
            ALL_REPORTS,
            { id: 'funnel',            itemName: 'Funnel Report' },
            { id: 'transactions',      itemName: 'Transactions Report' },
            { id: 'payment-transactions', itemName: 'Payment Transaction Report' },
            { id: 'order-transaction', itemName: 'Order Transaction Report' },
            { id: 'recon-transaction', itemName: 'Recon Transaction Report' },
            { id: 'enbd-eod',          itemName: 'ENBD EOD Report' },
            { id: 'recon-txn-compare', itemName: 'ENBD Recon Transaction Compare Report' },
            { id: 'summary',           itemName: 'Summary Report' }
          ];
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
      },
      error: () => {
        // Hard fallback
        this.reportTypes = [
          ALL_REPORTS,
          { id: 'funnel',            itemName: 'Funnel Report' },
          { id: 'transactions',      itemName: 'Transactions Report' },
          { id: 'payment-transactions', itemName: 'Payment Transaction Report' },
          { id: 'order-transaction', itemName: 'Order Transaction Report' },
          { id: 'recon-transaction', itemName: 'Recon Transaction Report' },
          { id: 'enbd-eod',          itemName: 'ENBD EOD Report' },
          { id: 'recon-txn-compare', itemName: 'ENBD Recon Transaction Compare Report' },
          { id: 'summary',           itemName: 'Summary Report' }
        ];
        const currentChild = this.route.firstChild;
        if (!currentChild) {
          setTimeout(() => this.navigateToReport('funnel'), 0);
        }
      }
    });
  }

  onReportTypeChange(value: VmsSelectOption | string): void {
    const reportId = typeof value === 'string' ? value : value?.id as string;
    this.selectedReportType = this.reportTypes.find(r => r.id === reportId) || this.firstReport || ALL_REPORTS;
    localStorage.setItem('selectedScheduleReportType', reportId);
    this.navigateToReport(reportId);
  }

  private navigateToReport(reportType: string): void {
    this.router.navigate([reportType], { relativeTo: this.route });
  }
}
