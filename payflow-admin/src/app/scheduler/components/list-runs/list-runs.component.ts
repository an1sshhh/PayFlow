import {
  Component,
  Input,
  Output,
  EventEmitter,
  OnInit,
  OnChanges,
  SimpleChanges,
  inject,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
} from '@angular/core';
import { CommonModule } from '@angular/common';

// VMS Components
import {
  VmsTableComponent,
  TableColumn,
  TableRow,
} from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

// Services
import type { JobRun } from '../../../services/scheduler.service';
import { SchedulerService } from '../../../services/scheduler.service';

interface JobRunRow extends TableRow {
  runId?: string;
  jobId: string;
  runNumber: number;
  triggeredBy: string;
  triggerNote?: string;
  status?: string;
  finalStatus: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  attempt: number;
  steps?: any[];
  createdAt: string;
  updatedAt: string;
  error?: string;
  expandedList?: { [key: string]: any }[];
}

@Component({
  selector: 'app-list-runs',
  standalone: true,
  imports: [CommonModule, VmsTableComponent, VmsButtonComponent, VmsSpinnerComponent, VmsPaginationComponent],
  templateUrl: './list-runs.component.html',
  styleUrl: './list-runs.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ListRunsComponent implements OnInit, OnChanges {
  private readonly schedulerService = inject(SchedulerService);
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() isOpen: boolean = false;
  @Input() runData: any[] = []; // Receive run data from parent component
  @Output() close = new EventEmitter<void>();

  allData: JobRunRow[] = [];
  tableData: JobRunRow[] = [];
  isLoading: boolean = false;
  currentPage: number = 1;
  pageSize: number = 10;
  totalRecords: number = 0;
  expandable = true;
  expandedType: 'default' | 'event' = 'event';

  readonly tableColumns: TableColumn[] = [
    { key: 'jobId', label: 'Job ID' },
    { key: 'runNumber', label: 'Run Number' },
    { key: 'triggeredBy', label: 'Triggered By' },
    { key: 'triggerNote', label: 'Trigger Note' },
    {
      key: 'finalStatus',
      label: 'Status',
      type: 'badge',
      badgeMapping: {
        colors: {
          success: 'green',
          failed: 'red',
          running: 'orange',
          pending: 'orange',
          error: 'red',
        },
      },
    },
    { key: 'attempt', label: 'Attempt' },
    { key: 'startedAt', label: 'Started At' },
    { key: 'completedAt', label: 'Completed At' },
    { key: 'durationMs', label: 'Duration (ms)' },
    { key: 'createdAt', label: 'Created At' },
    { key: 'updatedAt', label: 'Updated At' },
  ];

  readonly expandedColumns: TableColumn[] = [
    { key: 'stepName', label: 'Step Name' },
    {
      key: 'status',
      label: 'Status',
      type: 'badge',
      badgeMapping: {
        colors: {
          success: 'green',
          failed: 'red',
          skipped: 'grey',
          running: 'orange',
          pending: 'orange',
          partial: 'orange',
          timeout: 'red',
        },
      },
    },
    { key: 'output', label: 'Details' },
    { key: 'error', label: 'Error' },
  ];

  ngOnInit(): void {
    // Data is passed from parent, no need to load
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['runData'] && this.runData && this.runData.length >= 0) {
      this.processRunData();
    }
  }

  processRunData(): void {
    // Process the run data passed from parent component
    const runsData = Array.isArray(this.runData) ? this.runData : [];

    // Transform runs to proper format for table
    this.allData = runsData.map((run: any) => ({
      ...run,
      id: run._id || run.runId || `${run.jobId}-${run.runNumber}`,
      jobId: run.jobId,
      runNumber: run.runNumber,
      triggeredBy: run.triggeredBy,
      triggerNote: run.triggerNote || '-',
      finalStatus: this.normalizeStatus(run.finalStatus),
      attempt: run.attempt || 0,
      startedAt: this.formatDate(run.startedAt),
      completedAt: this.formatDate(run.completedAt),
      durationMs: run.durationMs || 0,
      createdAt: this.formatDate(run.createdAt),
      updatedAt: this.formatDate(run.updatedAt),
      expandedList: Array.isArray(run.steps)
        ? run.steps.map((step: any) => ({
            stepName: step.stepName || step.name || '-',
            status: (step.status || step.finalStatus || 'pending').toLowerCase(),
            output: this.formatStepOutput(step),
            error: this.extractErrorMessage(step)|| '-',
          }))
        : [],
    })) as JobRunRow[];

    this.totalRecords = this.allData.length;
    this.currentPage = 1;
    this.updateTableData();
  }

  private extractErrorMessage(step: any): string {
    // Handle various error formats
    if (!step.error && !step.errorMessage) {
      return step.status === 'failed' ? 'Unknown error' : '-';
    }

    const error = step.error || step.errorMessage;

    // If error is an object, try to extract message or stringify
    if (typeof error === 'object' && error !== null) {
      if (error.message) {
        return error.message;
      }
      if (error.msg) {
        return error.msg;
      }
    }
    return String(error);
  }

  private formatStepOutput(step: any): string {
    const output = step.output;
    const warning = step.warning;

    // For skipped steps, show the reason
    if (step.status === 'skipped' && warning) {
      return warning;
    }

    if (!output) return '-';

    // If output is a string, return directly
    if (typeof output === 'string') return output;

    // If output is an object, format key-value pairs
    if (typeof output === 'object' && output !== null) {
      const entries = Object.entries(output)
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => `${k}: ${v}`)
        .join(' | ');
      return entries || '-';
    }

    return String(output);
  }

  updateTableData(): void {
    const startIndex = (this.currentPage - 1) * this.pageSize;
    const endIndex = startIndex + this.pageSize;
    this.tableData = this.allData.slice(startIndex, endIndex);
    this.cdr.markForCheck();
  }

  onPaginationChange(event: { page: number; pageSize: number }): void {
    this.currentPage = event.page;
    this.pageSize = event.pageSize;
    this.updateTableData();
  }

  private normalizeStatus(status: string): string {
    if (!status) return 'pending';
    return status.toLowerCase();
  }

  private formatDate(dateString: string | undefined): string {
    if (!dateString) return '-';
    try {
      const date = new Date(dateString);
      return date.toLocaleString();
    } catch {
      return dateString;
    }
  }

  closeModal(): void {
    this.close.emit();
  }
}
