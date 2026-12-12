import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  inject,
  signal,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Subscription, finalize, timer } from 'rxjs';

import { environment } from '../../environments/environment';
import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSelectComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { DEFAULT_PAGE_SIZE, PageChangeEvent, Pagination } from '../shared/models/common.model';
import {
  ReconReportStatus,
  ReconciliationReport,
  ReconciliationReportListQuery,
  SyncGatewayTransactionsResult,
} from '../shared/models/reconciliation.model';
import { DatePipe, MoneyPipe } from '../shared/pipes';
import { ApiService } from '../shared/services/api.service';
import { ToasterService } from '../shared/services/toaster.service';
import { UserService } from '../shared/services/user.service';
import { ReconciliationAddComponent } from './reconciliation-add/reconciliation-add.component';
import {
  RECON_DISPLAY_CURRENCY,
  ReconciliationService,
  SYNC_PERIOD_OPTIONS,
} from './reconciliation.service';

/**
 * Reconciliation reports: run history, matched vs discrepancies, new runs (admin), and the
 * acquirer sync that refreshes the gateway side from the acquirers before a run.
 */
@Component({
  selector: 'app-reconciliation',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    MoneyPipe,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSelectComponent,
    PfTableCellDirective,
    PfTableComponent,
    ReconciliationAddComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './reconciliation.component.html',
  styleUrls: ['./reconciliation.component.scss'],
})
export class ReconciliationComponent implements OnInit {
  protected readonly service = inject(ReconciliationService);
  private readonly userService = inject(UserService);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);
  private readonly destroyRef = inject(DestroyRef);
  private readonly toaster = inject(ToasterService);

  protected readonly canWrite = this.userService.canWritePage(PAGE_PERMISSIONS.reconciliation);
  protected readonly currency = RECON_DISPLAY_CURRENCY;

  protected readonly loading = signal(false);
  protected readonly rows = signal<ReconciliationReport[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly loadError = signal<string | null>(null);
  protected readonly autoRefreshing = signal(false);
  protected readonly query = signal<ReconciliationReportListQuery>({
    page: 1,
    limit: DEFAULT_PAGE_SIZE,
    sort: '-createdAt',
  });
  protected readonly runOpen = signal(false);

  // ── Acquirer sync (POST /reconciliation/sync) ──────────────────────────
  protected readonly syncPeriodOptions = SYNC_PERIOD_OPTIONS;
  protected readonly syncForm = this.fb.nonNullable.group({
    hours: this.fb.nonNullable.control<string | number | boolean | null>(
      SYNC_PERIOD_OPTIONS[0].value,
    ),
  });
  protected readonly syncing = signal(false);
  protected readonly syncResult = signal<SyncGatewayTransactionsResult | null>(null);
  protected readonly syncError = signal<string | null>(null);

  protected readonly statusOptions = this.service.reportStatusOptions();
  protected readonly gatewayOptions = this.service.gatewayOptions();

  protected readonly filters = this.fb.group({
    status: this.fb.control<string | number | boolean | null>(null),
    gatewayCode: this.fb.control<string | number | boolean | null>(null),
  });

  protected readonly columns: PfTableColumn<ReconciliationReport>[] = [
    {
      key: 'id',
      label: 'Report',
      type: 'code',
      link: (row) => ['/reconciliation', 'reports', row.id],
    },
    {
      key: 'gatewayCodes',
      label: 'Gateways',
      format: (row) => this.service.gatewaysLabel(row),
      hideOn: 'mobile',
    },
    { key: 'period', label: 'Period', hideOn: 'tablet' },
    { key: 'status', label: 'Status', type: 'badge', badgeDomain: 'reconciliation' },
    {
      key: 'matched',
      label: 'Matched',
      align: 'right',
      format: (row) => this.service.matchedLabel(row),
      hideOn: 'mobile',
    },
    { key: 'discrepancies', label: 'Discrepancies', align: 'right' },
    { key: 'createdAt', label: 'Run at', type: 'date', sortable: true, hideOn: 'mobile' },
  ];

  private poll: Subscription | null = null;

  constructor() {
    this.destroyRef.onDestroy(() => this.poll?.unsubscribe());
  }

  ngOnInit(): void {
    this.apply();
  }

  protected apply(): void {
    const value = this.filters.getRawValue();
    this.query.set({
      page: 1,
      limit: this.query().limit,
      sort: this.query().sort,
      status:
        typeof value.status === 'string' && value.status
          ? (value.status as ReconReportStatus)
          : undefined,
      gatewayCode:
        typeof value.gatewayCode === 'string' && value.gatewayCode ? value.gatewayCode : undefined,
    });
    this.load();
  }

  protected reset(): void {
    this.filters.reset({ status: null, gatewayCode: null });
    this.apply();
  }

  protected onPage(event: PageChangeEvent): void {
    this.query.update((query) => ({ ...query, ...event }));
    this.load();
  }

  protected onSort(sort: string): void {
    this.query.update((query) => ({ ...query, sort, page: 1 }));
    this.load();
  }

  protected open(report: ReconciliationReport): void {
    void this.router.navigate(['/reconciliation', 'reports', report.id]);
  }

  /** Pulls the acquirers' transactions of the chosen period into the gateway side. */
  protected syncNow(): void {
    if (!this.canWrite || this.syncing()) {
      return;
    }
    const hours = Number(this.syncForm.getRawValue().hours) || SYNC_PERIOD_OPTIONS[0].value;
    this.syncing.set(true);
    this.syncError.set(null);
    this.service
      .syncTransactions(this.service.buildSyncRequest(hours), { skipErrorToast: true })
      .pipe(finalize(() => this.syncing.set(false)))
      .subscribe({
        next: (response) => {
          this.syncResult.set(response.data);
          this.toaster.success(response.message || 'Gateway transactions synchronized');
        },
        error: (error: unknown) => {
          this.syncResult.set(null);
          this.syncError.set(ApiService.toApiError(error).message);
        },
      });
  }

  protected onQueued(report: ReconciliationReport): void {
    void this.router.navigate(['/reconciliation', 'reports', report.id]);
  }

  /** `silent` = background refresh while runs are in progress. */
  protected load(silent = false): void {
    this.poll?.unsubscribe();
    this.poll = null;
    if (!silent) {
      this.loading.set(true);
    }
    this.loadError.set(null);
    this.service
      .listReports(this.query())
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (response) => {
          this.rows.set(response.data);
          this.pagination.set(response.pagination ?? null);
          const active = response.data.some((report) => this.service.isActive(report.status));
          this.autoRefreshing.set(active);
          if (active) {
            this.poll = timer(environment.pollIntervalMs).subscribe(() => this.load(true));
          }
        },
        error: (error: unknown) => {
          if (!silent) {
            this.rows.set([]);
          }
          this.autoRefreshing.set(false);
          this.loadError.set(error instanceof Error ? error.message : 'Could not load the reports');
        },
      });
  }
}
