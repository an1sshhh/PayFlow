/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReportsApiService, ScheduleLog } from '../../../../services/reports-api.service';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

@Component({
  selector: 'app-logs',
  standalone: true,
  imports: [CommonModule, VmsSpinnerComponent],
  templateUrl: './logs.component.html',
  styleUrl: './logs.component.scss'
})
export class LogsComponent implements OnChanges {
  readonly scheduleId = input('');
  readonly merchantName = input('');

  private readonly reportsApiService = inject(ReportsApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  logs: ScheduleLog[] = [];
  loading = false;
  error = '';
  page = 1;
  pageSize = 10;
  total = 0;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['scheduleId'] && this.scheduleId()) {
      this.page = 1;
      this.loadLogs();
    }
  }

  loadLogs(): void {
    const scheduleId = this.scheduleId();
    if (!scheduleId) return;
    
    this.loading = true;
    this.error = '';
    
    this.reportsApiService.getScheduleLogs(scheduleId, this.page, this.pageSize)
      .subscribe({
        next: (res: any) => {
          const data = res?.data || res;
          this.logs = data?.items || [];
          this.total = data?.total || 0;
          this.loading = false;
          this.cdr.detectChanges();
        },
        error: (err: any) => {
          this.error = err?.error?.message || 'Failed to load logs';
          this.loading = false;
          this.cdr.detectChanges();
        }
      });
  }

  get totalPages(): number {
    return Math.ceil(this.total / this.pageSize);
  }

  get pageNumbers(): number[] {
    const pages: number[] = [];
    for (let i = 1; i <= this.totalPages; i++) pages.push(i);
    return pages;
  }

  onPageChange(p: number): void {
    this.page = p;
    this.loadLogs();
  }
}
