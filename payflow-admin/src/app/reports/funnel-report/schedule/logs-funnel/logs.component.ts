/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';
import { VmsSpinnerComponent } from '../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

export interface FunnelEmailLog {
  _id: string;
  funnel_config_id: string;
  merchant_name: string;
  from_date: string;
  to_date: string;
  recipient_emails: string[];
  status: 'success' | 'failed';
  attempt: number;
  error_message?: string;
  attachment_name?: string;
  sent_at: string;
}

@Component({
  selector: 'app-logs',
  standalone: true,
  imports: [CommonModule, VmsSpinnerComponent],
  templateUrl: './logs.component.html',
  styleUrl: './logs.component.scss'
})
export class LogsComponent implements OnChanges {
  readonly configId = input('');
  readonly merchantName = input('');

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  API_URL = environment.apiUrl;

  logs: FunnelEmailLog[] = [];
  loading = false;
  error = '';
  page = 1;
  pageSize = 10;
  total = 0;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['configId'] && this.configId()) {
      this.page = 1;
      this.loadLogs();
    }
  }

  loadLogs(): void {
    const configId = this.configId();
    if (!configId) return;
    this.loading = true;
    this.error = '';
    const url = `${this.API_URL}/base/funnel-email-logs/${configId}?page=${this.page}&pagesize=${this.pageSize}`;
    fetch(url, { credentials: 'include' })
      .then(r => r.json())
      .then((res: any) => {
        if (res.status) {
          this.logs = res.data.items;
          this.total = res.data.total;
        } else {
          this.error = res.message || 'Failed to load logs';
        }
        this.cdr.detectChanges();
      })
      .catch(() => { this.error = 'Failed to load logs'; })
      .finally(() => { this.loading = false; this.cdr.detectChanges(); });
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
