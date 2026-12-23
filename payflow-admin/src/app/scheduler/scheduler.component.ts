import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription, finalize } from 'rxjs';

import { MENU_PERMISSIONS } from '../app.permissions';
import {
  BadgeTone,
  PfApiPendingBannerComponent,
  PfBadgeComponent,
  PfButtonComponent,
  PfModalComponent,
  PfPageHeaderComponent,
  PfSearchBarComponent,
  PfSwitchComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../shared/components';
import { PageChangeEvent, Pagination } from '../shared/models';
import { SimpleAccessService, ToasterService } from '../shared/services';
import { apiErrorMessage, isApiPending } from '../shared/utils';
import { AddJobsComponent } from './components/add-jobs/add-jobs.component';
import { DeleteConfirmationComponent } from './components/delete-confirmation/delete-confirmation.component';
import { ListRunsComponent } from './components/list-runs/list-runs.component';
import {
  SCHEDULER_PAGE_SIZE,
  SCHEDULER_PAGE_SIZE_OPTIONS,
  SCHEDULER_SEARCH_DEBOUNCE_MS,
  SchedulerJobRow,
  SchedulerRunRow,
  runStatusLabel,
  runStatusTone,
  triggerTypeLabel,
} from './scheduler.models';
import { SchedulerService } from './scheduler.service';

/**
 * Configurations > Scheduler: the scheduled jobs (search by Job ID, enable / disable, add, edit,
 * delete) and the run logs of each job.
 */
@Component({
  selector: 'app-scheduler',
  standalone: true,
  imports: [
    AddJobsComponent,
    DeleteConfirmationComponent,
    ListRunsComponent,
    PfApiPendingBannerComponent,
    PfBadgeComponent,
    PfButtonComponent,
      PfModalComponent,
    PfPageHeaderComponent,
    PfSearchBarComponent,
    PfSwitchComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './scheduler.component.html',
  styleUrls: ['./scheduler.component.scss'],
})
export class SchedulerComponent implements OnInit {
  private readonly service = inject(SchedulerService);
  private readonly toaster = inject(ToasterService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.configScheduler, 'Edit'),
  );
  protected readonly canDelete = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.configScheduler, 'Delete'),
  );

  protected readonly searchDebounceMs = SCHEDULER_SEARCH_DEBOUNCE_MS;
  protected readonly pageSizeOptions = SCHEDULER_PAGE_SIZE_OPTIONS;

  protected readonly apiPending = signal(false);
  protected readonly loading = signal(false);
  protected readonly jobs = signal<SchedulerJobRow[]>([]);
  protected readonly pagination = signal<Pagination | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(SCHEDULER_PAGE_SIZE);
  /** Job ID search; while set, the table shows that one job. */
  protected readonly searchJobId = signal('');
  /** Jobs whose Enabled switch is being saved. */
  protected readonly toggling = signal<ReadonlySet<string>>(new Set());

  // Add / Edit Job
  protected readonly jobFormOpen = signal(false);
  protected readonly editingJob = signal<SchedulerJobRow | null>(null);

  // Logs (runs)
  protected readonly runsOpen = signal(false);
  protected readonly runsLoading = signal(false);
  protected readonly runs = signal<SchedulerRunRow[]>([]);
  protected readonly runsTitle = signal('Job runs');

  // Delete
  protected readonly jobToDelete = signal<SchedulerJobRow | null>(null);
  protected readonly deleting = signal(false);

  protected readonly columns: PfTableColumn<SchedulerJobRow>[] = [
    { key: 'jobId', label: 'Job ID', mono: true, copyable: true },
    { key: 'name', label: 'Job name' },
    { key: 'description', label: 'Description', hideOn: 'tablet' },
    {
      key: 'triggerType',
      label: 'Trigger type',
      format: (row) => triggerTypeLabel(row.triggerType),
      hideOn: 'mobile',
    },
    { key: 'lastStatus', label: 'Last status' },
    { key: 'isEnabled', label: 'Enabled', align: 'center' },
    { key: 'actions', label: '', type: 'action', align: 'right' },
  ];

  protected readonly actions = computed<PfTableAction<SchedulerJobRow>[]>(() => {
    const actions: PfTableAction<SchedulerJobRow>[] = [{ id: 'logs', label: 'Logs', icon: 'eye' }];
    if (this.canEdit()) {
      actions.push({ id: 'edit', label: 'Edit', icon: 'edit' });
    }
    if (this.canDelete()) {
      actions.push({ id: 'delete', label: 'Delete', icon: 'trash', tone: 'warning' });
    }
    return actions;
  });

  private listSubscription: Subscription | null = null;
  private runsSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.load();
  }

  /** Reloads what the table shows: the searched job or the current page. */
  protected reload(): void {
    if (this.searchJobId()) {
      this.performSearch(this.searchJobId());
    } else {
      this.load();
    }
  }

  protected onSearch(term: string): void {
    const jobId = term.trim();
    this.searchJobId.set(jobId);
    if (!jobId) {
      this.page.set(1);
      this.load();
      return;
    }
    this.performSearch(jobId);
  }

  protected onReset(): void {
    this.searchJobId.set('');
    this.page.set(1);
    this.limit.set(SCHEDULER_PAGE_SIZE);
    this.load();
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
    this.load();
  }

  protected onAction(event: PfTableActionEvent<SchedulerJobRow>): void {
    switch (event.action) {
      case 'logs':
        this.viewRuns(event.row);
        break;
      case 'edit':
        this.openJobForm(event.row);
        break;
      case 'delete':
        if (this.canDelete()) {
          this.jobToDelete.set(event.row);
        }
        break;
    }
  }

  protected openJobForm(job: SchedulerJobRow | null): void {
    this.editingJob.set(job);
    this.jobFormOpen.set(true);
  }

  protected onJobSaved(): void {
    this.editingJob.set(null);
    this.reload();
  }

  /** Enabled switch: saved at once, reverted when the save fails. */
  protected onToggle(job: SchedulerJobRow, value: boolean): void {
    if (!this.canEdit() || value === job.isEnabled) {
      return;
    }
    this.setEnabled(job.jobId, value);
    this.toggling.update((set) => new Set(set).add(job.jobId));
    this.service
      .updateJob(job.jobId, { isEnabled: value })
      .pipe(
        finalize(() =>
          this.toggling.update((set) => {
            const next = new Set(set);
            next.delete(job.jobId);
            return next;
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) =>
          this.toaster.success(response.message || (value ? 'Job enabled' : 'Job disabled')),
        error: (error: unknown) => {
          this.setEnabled(job.jobId, !value);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to update job'));
        },
      });
  }

  protected onDeleteConfirmed(): void {
    const job = this.jobToDelete();
    if (!job) {
      return;
    }
    this.deleting.set(true);
    this.service
      .deleteJob(job.jobId, true)
      .pipe(
        finalize(() => this.deleting.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success(response.message || 'Job deleted');
          this.jobToDelete.set(null);
          if (this.searchJobId() === job.jobId) {
            this.searchJobId.set('');
          }
          this.reload();
        },
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            this.jobToDelete.set(null);
            return;
          }
          this.toaster.error(`Failed to delete job: ${apiErrorMessage(error)}`);
        },
      });
  }

  protected onDeleteCancelled(): void {
    if (!this.deleting()) {
      this.jobToDelete.set(null);
    }
  }

  protected onRunsClosed(): void {
    this.runsSubscription?.unsubscribe();
    this.runs.set([]);
    this.runsTitle.set('Job runs');
  }

  protected statusLabel(status: string): string {
    return runStatusLabel(status);
  }

  protected statusTone(status: string): BadgeTone {
    return runStatusTone(status);
  }

  private load(): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .listJobs(this.page(), this.limit())
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => {
          this.apiPending.set(false);
          this.jobs.set(page.rows);
          this.pagination.set(page.pagination);
        },
        error: (error: unknown) => this.onListError(error),
      });
  }

  private performSearch(jobId: string): void {
    this.listSubscription?.unsubscribe();
    this.loading.set(true);
    this.listSubscription = this.service
      .getJob(jobId)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (job) => {
          this.apiPending.set(false);
          this.jobs.set(job ? [job] : []);
          this.pagination.set(null);
        },
        error: (error: unknown) => {
          // An unknown Job ID simply shows no rows.
          if (isApiPending(error)) {
            this.onListError(error);
            return;
          }
          this.jobs.set([]);
          this.pagination.set(null);
        },
      });
  }

  private onListError(error: unknown): void {
    this.jobs.set([]);
    this.pagination.set(null);
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error, 'Failed to load jobs'));
  }

  private viewRuns(job: SchedulerJobRow): void {
    this.runsSubscription?.unsubscribe();
    this.runsTitle.set(job.name || job.jobId);
    this.runs.set([]);
    this.runsOpen.set(true);
    this.runsLoading.set(true);
    this.runsSubscription = this.service
      .runsForJob(job.jobId)
      .pipe(
        finalize(() => this.runsLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (runs) => this.runs.set(runs),
        error: (error: unknown) => {
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          this.toaster.error(apiErrorMessage(error, 'Failed to load job runs'));
        },
      });
  }

  private setEnabled(jobId: string, isEnabled: boolean): void {
    this.jobs.update((rows) => rows.map((row) => (row.jobId === jobId ? { ...row, isEnabled } : row)));
  }
}
