import { Component, OnInit, ChangeDetectorRef, ChangeDetectionStrategy, input, output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { SftpSchedulerService, SchedulerJourneyLog } from '../../services/sftp-scheduler.service';
import { ActivityLogService } from '../../../shared/services/activity-log.service';

@Component({
  selector: 'app-journey-detail',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './journey-detail.component.html',
  styleUrls: ['./journey-detail.component.scss'],
  changeDetection: ChangeDetectionStrategy.Default
})
export class JourneyDetailComponent implements OnInit {
  readonly jobId = input.required<string>();
  readonly jobName = input.required<string>();
  readonly cancel = output<void>();

  journeyLogs: SchedulerJourneyLog[] = [];
  isLoading = false;
  error: string | null = null;

  constructor(
    private sftpSchedulerService: SftpSchedulerService,
    private cdr: ChangeDetectorRef,
    private activityLogService: ActivityLogService
  ) { }

  ngOnInit(): void {
    this.loadJourneyLogs();
  }

  loadJourneyLogs(): void {
    const jobId = this.jobId();
    if (!jobId) {
      this.error = 'Job ID is not provided';
      this.isLoading = false;
      this.cdr.detectChanges();
      return;
    }

    this.isLoading = true;
    this.error = null;
    this.journeyLogs = [];
    this.cdr.detectChanges();

    this.sftpSchedulerService.getSchedulerJourneyLogs(jobId).subscribe({
      next: (response: any) => {

        // Handle different response structures
        if (response && response.data && Array.isArray(response.data)) {
          // Response with { data: [...] } structure
          this.journeyLogs = response.data;
        } else if (Array.isArray(response)) {
          // Response is directly an array
          this.journeyLogs = response;
        } else {
          // Unknown structure
          console.warn('Unknown response structure:', response);
          this.journeyLogs = [];
          this.error = 'Unexpected response format from server';
        }

        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        console.error('Error loading journey logs:', err);
        this.error = err?.error?.message || 'Failed to load journey logs';
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  getStepStatusBadgeClass(status: string): string {
    switch (status) {
      case 'success':
        return 'badge-success';
      case 'failed':
        return 'badge-danger';
      case 'pending':
        return 'badge-warning';
      default:
        return 'badge-secondary';
    }
  }

  getStepStatusIcon(status: string): string {
    switch (status) {
      case 'success':
        return '✓';
      case 'failed':
        return '✕';
      case 'pending':
        return '⧖';
      default:
        return '-';
    }
  }

  formatDate(date: any): string {
    if (!date) return 'N/A';
    return new Date(date).toLocaleString('en-IN');
  }

  closeModal(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancel.emit();
  }

  getSuccessCount(): number {
    return this.journeyLogs.filter((log: SchedulerJourneyLog) => log.step_status === 'success').length;
  }

  getFailedCount(): number {
    return this.journeyLogs.filter((log: SchedulerJourneyLog) => log.step_status === 'failed').length;
  }

  downloadErrorDetails(errorDetails: any): void {
    if (!errorDetails) return;

    const dataStr = JSON.stringify(errorDetails, null, 2);
    const dataBlob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `error-details-${this.jobId()}.json`;
    link.click();
    URL.revokeObjectURL(url);

    // Log the export action to Activity Logs
    this.activityLogService.logExport({
      module_name: 'SFTP Scheduler Logs',
      module_label: 'SFTP Scheduler Logs',
      action_description: 'Export error details from scheduler journey logs',
      file_name: `error-details-${this.jobId()}.json`
    });
  }
}
