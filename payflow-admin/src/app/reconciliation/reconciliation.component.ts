import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription, finalize, timer } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfCheckboxComponent,
  PfDatePickerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTab,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfTabsComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination, SelectOption } from '../shared/models/common.model';
import {
  ReconReportStatus,
  ReconciliationReport,
  ReconciliationReportListQuery,
} from '../shared/models/reconciliation.model';
import { MoneyPipe } from '../shared/pipes';
import { SimpleAccessService } from '../shared/services/simple-access.service';
import { UserService } from '../shared/services/user.service';
import { istTodayValue } from '../shared/utils';
import { ReconciliationAddComponent } from './components/reconciliation-add/reconciliation-add.component';
import { ReconciliationUploadsComponent } from './components/reconciliation-uploads/reconciliation-uploads.component';
import {
  RECON_ACTIVE_REFRESH_MS,
  RECON_DISPLAY_CURRENCY,
  RECON_PAGE_SIZE,
  RECON_REFRESH_MS,
  RECON_TYPE_LABEL,
  ReconciliationService,
} from './reconciliation.service';

/**
 * Payments > Reconciliation: reconciliation runs per acquirer, their status and results, and new
 * runs ('New reconciliation', super admin). Refreshes every 30 s, and every 5 s while a run is in progress.
 */
@Component({
  selector: 'app-reconciliation',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    MoneyPipe,
    PfButtonComponent,
    PfCheckboxComponent,
    PfDatePickerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfTabsComponent,
    ReconciliationAddComponent,
    ReconciliationUploadsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reconciliation.component.html',
  styleUrls: ['./reconciliation.component.scss'],
})
export class ReconciliationComponent implements OnInit {
  protected readonly service = inject(ReconciliationService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly router = inject(Router);
  private readonly userService = inject(UserService);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.reconciliation, 'Edit'),
  );
  protected readonly currency = RECON_DISPLAY_CURRENCY;
  protected readonly today = istTodayValue();
  protected readonly statusOptions = this.service.reportStatusOptions();
  protected readonly acquirers = signal<SelectOption[]>([]);
  protected readonly merchantOptions = this.userService.merchantOptions;

  /** Runs compare acquirer records with PayFlow; uploaded files are the reference's CSV recon. */
  protected readonly tabs: PfTab[] = [
    { id: 'runs', label: 'Reconciliation runs', icon: 'reconciliation' },
    { id: 'uploads', label: 'Uploaded files', icon: 'upload' },
  ];
  protected readonly tab = signal<'runs' | 'uploads'>('runs');

  protected readonly filters = this.fb.nonNullable.group({
    from: [''],
    to: [''],
    byAcquirer: [false],
    gatewayCode: this.fb.control<string | number | boolean | null>(null),
    status: this.fb.control<string | number | boolean | null>(null),
  });
  protected readonly byAcquirer = toSignal(this.filters.controls.byAcquirer.valueChanges, {
    initialValue: false,
  });

  protected readonly loading = signal(false);
  private readonly reports = signal<ReconciliationReport[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  /** Dates applied with the last Search (filtered on the run date of the loaded page). */
  private readonly appliedDates = signal<{ from: string; to: string }>({ from: '', to: '' });
  protected readonly rows = computed(() =>
    this.service.filterByRunDate(this.reports(), this.appliedDates().from, this.appliedDates().to),
  );
  protected readonly hasActiveRun = computed(() =>
    this.reports().some((report) => this.service.isActive(report.status)),
  );
  private readonly query = signal<ReconciliationReportListQuery>({
    page: 1,
    limit: RECON_PAGE_SIZE,
    sort: '-createdAt',
  });
  protected readonly runOpen = signal(false);
  private readonly uploads = viewChild(ReconciliationUploadsComponent);
  protected readonly refreshing = computed(() =>
    this.tab() === 'uploads' ? (this.uploads()?.loading() ?? false) : this.loading(),
  );

  protected readonly columns: PfTableColumn<ReconciliationReport>[] = [
    { key: 'createdAt', label: 'Recon date', type: 'date' },
    {
      key: 'reconType',
      label: 'Recon type',
      format: () => RECON_TYPE_LABEL,
      hideOn: 'tablet',
    },
    {
      key: 'gatewayCodes',
      label: 'Merchant/acquirer',
      format: (row) => this.service.acquirerNames(row, this.acquirers()),
      hideOn: 'mobile',
    },
    { key: 'periodStart', label: 'Start date', type: 'date', hideOn: 'tablet' },
    { key: 'periodEnd', label: 'End date', type: 'date', hideOn: 'tablet' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'reconciliation' },
    {
      key: 'matched',
      label: 'Matched',
      align: 'right',
      format: (row) => this.service.matchedLabel(row),
      hideOn: 'mobile',
    },
    { key: 'discrepancies', label: 'Discrepancies', align: 'right' },
  ];
  protected readonly actions: PfTableAction<ReconciliationReport>[] = [
    { id: 'view', label: 'View', icon: 'eye' },
  ];

  private request: Subscription | null = null;
  private refresh: Subscription | null = null;

  ngOnInit(): void {
    this.service
      .acquirerOptions()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((options) => this.acquirers.set(options));
    this.destroyRef.onDestroy(() => {
      this.request?.unsubscribe();
      this.refresh?.unsubscribe();
    });
    this.search();
  }

  /** Applies the filters: status and acquirer on the server, dates on the loaded page. */
  protected search(): void {
    const value = this.filters.getRawValue();
    this.appliedDates.set({ from: value.from, to: value.to });
    this.query.set({
      page: 1,
      limit: this.query().limit,
      sort: '-createdAt',
      status:
        typeof value.status === 'string' && value.status
          ? (value.status as ReconReportStatus)
          : undefined,
      gatewayCode:
        value.byAcquirer && typeof value.gatewayCode === 'string' && value.gatewayCode
          ? value.gatewayCode
          : undefined,
    });
    this.load();
  }

  /**
   * Back to the state the page opened with: no dates, acquirer or status. (Resetting to today
   * filtered the loaded page down to nothing while the footer still counted every run.)
   */
  protected reset(): void {
    this.filters.reset({
      from: '',
      to: '',
      byAcquirer: false,
      gatewayCode: null,
      status: null,
    });
    this.search();
  }

  protected onAcquirerToggle(checked: boolean): void {
    if (!checked) {
      this.filters.controls.gatewayCode.setValue(null);
    }
  }

  protected onPage(event: PageChangeEvent): void {
    this.query.update((query) => ({ ...query, ...event }));
    this.load();
  }

  protected onAction(event: PfTableActionEvent<ReconciliationReport>): void {
    if (event.action === 'view') {
      void this.router.navigate(['/reconcillation', 'reports', event.row.id]);
    }
  }

  /** The header refresh reloads whichever tab is shown. */
  protected refreshTab(): void {
    if (this.tab() === 'uploads') {
      this.uploads()?.reload();
    } else {
      this.load();
    }
  }

  /** Header action of the 'Uploaded files' tab. */
  protected openUpload(): void {
    this.uploads()?.openUpload();
  }

  protected selectTab(tabId: string): void {
    this.tab.set(tabId === 'uploads' ? 'uploads' : 'runs');
  }

  protected onQueued(): void {
    this.load();
  }

  /** `silent` = timed refresh (no loading state, the rows stay on screen on failure). */
  protected load(silent = false): void {
    this.request?.unsubscribe();
    this.refresh?.unsubscribe();
    if (!silent) {
      this.loading.set(true);
    }
    this.request = this.service
      .listReports(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.reports.set(response.data);
          this.pagination.set(response.pagination ?? null);
          this.scheduleRefresh();
        },
        error: () => {
          if (!silent) {
            this.reports.set([]);
          }
          this.scheduleRefresh();
        },
      });
  }

  private scheduleRefresh(): void {
    this.refresh?.unsubscribe();
    const delay = this.hasActiveRun() ? RECON_ACTIVE_REFRESH_MS : RECON_REFRESH_MS;
    this.refresh = timer(delay)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.load(true));
  }
}
