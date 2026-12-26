import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  inject,
  ViewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';
import { takeUntil, debounceTime } from 'rxjs/operators';

// VMS Components
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsCardComponent } from '../shared/components/layout-components/vms-card/vms-card.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsSpinnerComponent } from '../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import {
  VmsTableComponent,
  TableColumn,
  TableRow,
  ActionOption,
} from '../shared/components/data-components/vms-table/vms-table.component';

// Services
import { SchedulerService } from '../services/scheduler.service';

// Child Components
import { AddJobsComponent } from './components/add-jobs/add-jobs.component';
import { ListRunsComponent } from './components/list-runs/list-runs.component';
import { DeleteConfirmationComponent } from './components/delete-confirmation/delete-confirmation.component';

interface SchedulerJobRow extends TableRow {
  jobId: string;
  name: string;
  description: string;
  triggerType: string;
  handler: string;
  isEnabled: boolean;
  retries: number;
  lastStatus: string;
}

@Component({
  selector: 'app-scheduler',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CommonModule,
    FormsModule,
    VmsTableComponent,
    VmsButtonComponent,
    VmsCardComponent,
    VmsInputComponent,
    VmsPaginationComponent,
    VmsSpinnerComponent,
    VmsToastComponent,
    VmsModalComponent,
    AddJobsComponent,
    ListRunsComponent,
    DeleteConfirmationComponent,
  ],
  templateUrl: './scheduler.component.html',
  styleUrl: './scheduler.component.scss',
})
export class SchedulerComponent implements OnInit, OnDestroy {
  private readonly schedulerService = inject(SchedulerService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();
  private readonly searchSubject$ = new Subject<string>();

  // Table columns — no isEnabled column here; handled by toggleKey
  readonly tableColumns: TableColumn[] = [
    { key: 'jobId',       label: 'Job ID' },
    { key: 'name',        label: 'Job Name' },
    { key: 'description', label: 'Description' },
    { key: 'triggerType', label: 'Trigger Type' },
    {
      key: 'lastStatus',
      label: 'Last Status',
      type: 'badge',
      badgeMapping: {
        colors: {
          success: 'green',
          partial: 'orange',
          running: 'orange',
          pending: 'orange',
          missed:  'orange',
          failed:  'red',
          timeout: 'red',
          skipped: 'grey',
        },
      },
    },
  ];

  // toggleKey wires vms-table's built-in switch column to the isEnabled field
  readonly toggleKey = 'isEnabled';
  readonly toggleLabel = 'Enabled';
  readonly viewOptions: ActionOption[] = [
    { label: 'Logs', icon: 'eye' },
  ];
  // 3 action options — now works regardless of count after the vms-table fix
  readonly actionOptions: ActionOption[] = [
    { label: 'Logs',   icon: 'eye' },
    { label: 'Edit',   icon: 'edit' },
    { label: 'Delete', icon: 'trash' },
  ];

  tableData: SchedulerJobRow[] = [];
  isLoading = false;
  isAddJobModalOpen = false;
  isListRunsModalOpen = false;
  isDeleteConfirmationOpen = false;
  runData: any[] = [];
  selectedJobIdTitle = '';
  isEditMode = false;
  editingJob: SchedulerJobRow | null = null;
  jobToDelete: SchedulerJobRow | null = null;
  searchJobId = '';

  // Toast
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'error';
  showToast = false;

  // Pagination
  currentPage = 1;
  pageSize = 10;
  totalRecords = 0;

  @ViewChild(AddJobsComponent) addJobsRef!: AddJobsComponent;

  ngOnInit(): void {
    this.searchSubject$
      .pipe(debounceTime(300), takeUntil(this.destroy$))
      .subscribe((term) => this.performSearch(term));
    this.loadSchedulerJobs();
  }

  loadSchedulerJobs(page = 1, limit = 10): void {
    this.isLoading = true;
    this.schedulerService.getJobs(page, limit).subscribe({
      next: (response) => {
        const jobsData = response.data?.data || [];
        const paginationData = response.data?.pagination;

        this.tableData = jobsData.map((job) => ({
          ...job,
          id: (job as any)['_id'] || job.jobId,
          lastStatus: job.lastStatus ?? 'pending',
        })) as SchedulerJobRow[];

        if (paginationData) {
          this.currentPage  = paginationData.page;
          this.pageSize     = paginationData.limit;
          this.totalRecords = paginationData.total > 0 ? paginationData.total : jobsData.length;
        } else {
          this.totalRecords = jobsData.length;
        }
        this.isLoading = false;
        this.cdr.markForCheck();
      },
      error: () => {
        this.isLoading = false;
        this.cdr.markForCheck();
      },
    });
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.currentPage = event.page;
    this.pageSize    = event.pageSize;
    this.loadSchedulerJobs(event.page, event.pageSize);
  }

  onReset(): void {
    this.searchJobId  = '';
    this.currentPage  = 1;
    this.pageSize     = 10;
    this.loadSchedulerJobs(1, 10);
  }

  onSearchJobId(): void {
    this.searchSubject$.next(this.searchJobId);
  }

  private performSearch(term: string): void {
    if (!term?.trim()) {
      this.loadSchedulerJobs(1, 10);
      return;
    }
    this.isLoading = true;
    this.schedulerService
      .getJobById(term.trim())
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response) => {
          const job = response.data ?? (response as any);
          this.tableData = job
            ? [{ ...job, id: (job as any)['_id'] || job.jobId, lastStatus: job.lastStatus ?? 'pending' } as SchedulerJobRow]
            : [];
          this.isLoading = false;
          this.cdr.markForCheck();
        },
        error: () => {
          this.tableData = [];
          this.isLoading = false;
          this.cdr.markForCheck();
        },
      });
  }

  onActionClicked(action: { option: ActionOption; row: TableRow }): void {
    const job = action.row as SchedulerJobRow;
    switch (action.option.label) {
      case 'Logs':   this.viewJob(job);   break;
      case 'Edit':   this.editJob(job);   break;
      case 'Delete': this.deleteJob(job); break;
    }
  }

  // Fired by vms-table's (toggleChanged) output
  onToggleChanged(event: { row: TableRow; value: boolean }): void {
    const job = event.row as SchedulerJobRow;
    const newValue = event.value;
    const target = this.tableData.find(j => j.jobId === job.jobId);

    this.schedulerService.updateJob(job.jobId, { isEnabled: newValue })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => this.cdr.markForCheck(),
        error: () => {
          // Revert on failure
          if (target) target.isEnabled = !newValue;
          this.cdr.markForCheck();
        },
      });
  }

  viewJob(job: SchedulerJobRow): void {
    this.isLoading = true;
    this.selectedJobIdTitle = job.name || job.jobId;
    this.runData = [];

    this.schedulerService
      .getRunsForJob(job.jobId)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response) => {
          const runsData = response.data?.data ?? (response as any).data ?? [];
          this.runData = Array.isArray(runsData) ? runsData : [];
          this.isLoading = false;
          this.isListRunsModalOpen = true;
          this.cdr.markForCheck();
        },
        error: () => {
          this.isLoading = false;
          this.cdr.markForCheck();
        },
      });
  }

  editJob(job: SchedulerJobRow): void {
    this.isEditMode = true;
    this.editingJob = job;
    this.isAddJobModalOpen = true;
  }

  deleteJob(job: SchedulerJobRow): void {
    this.jobToDelete = job;
    this.isDeleteConfirmationOpen = true;
  }

  onDeleteConfirmed(): void {
    if (!this.jobToDelete) return;
    this.isLoading = true;
    this.schedulerService
      .deleteJob(this.jobToDelete.jobId, true)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.isLoading = false;
          this.isDeleteConfirmationOpen = false;
          this.jobToDelete = null;
          setTimeout(() => this.loadSchedulerJobs(), 500);
        },
        error: (err) => {
          this.isLoading = false;
          this.displayToast(`Failed to delete job: ${err.error?.message ?? err.message}`, 'error');
        },
      });
  }

  onDeleteCancelled(): void {
    this.isDeleteConfirmationOpen = false;
    this.jobToDelete = null;
  }

  openAddJobModal(): void {
    this.isEditMode = false;
    this.editingJob = null;
    this.isAddJobModalOpen = true;
  }

  closeAddJobModal(): void {
    this.isAddJobModalOpen = false;
    this.isEditMode = false;
    this.editingJob = null;
  }

  onSubmitAddJob(): void {
    this.addJobsRef?.onSubmit();
  }

  onJobAdded(): void {
    this.closeAddJobModal();
    setTimeout(() => this.loadSchedulerJobs(), 500);
  }

  onJobError(message: string): void {
    this.displayToast(message, 'error');
  }

  displayToast(message: string, type: 'success' | 'error' | 'warning' | 'info' = 'error'): void {
    this.toastMessage = message;
    this.toastType    = type;
    this.showToast    = true;
    this.cdr.markForCheck();
  }

  onToastClosed(): void {
    this.showToast    = false;
    this.toastMessage = '';
    this.cdr.markForCheck();
  }

  closeListRunsModal(): void {
    this.isListRunsModalOpen = false;
    this.runData = [];
    this.selectedJobIdTitle = '';
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
