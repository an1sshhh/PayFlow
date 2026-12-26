import {
  Component,
  Input,
  OnInit,
  OnDestroy,
  inject,
  ChangeDetectorRef,
  output
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subject, takeUntil, first, catchError, of, forkJoin } from 'rxjs';

// VMS Components
import { VmsModalComponent } from '../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsCardComponent } from '../../../../shared/components/layout-components/vms-card/vms-card.component';
import { VmsPaginationComponent } from '../../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

// Services
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';

interface EmailLog {
  merchantName: string;
  emailIds: string[];
  emailIDs?: string[]; // For instant reports
  status: string;
  attachments: string[];
  sentAt: string;
  errorMessage?: string;
}

interface TabConfig {
  key: string;
  label: string;
}

@Component({
  selector: 'app-view-logs',
  standalone: true,
  imports: [
    CommonModule,
    VmsModalComponent,
    VmsButtonComponent,
    VmsCardComponent,
    VmsPaginationComponent
  ],
  templateUrl: './view-logs.component.html',
  styleUrl: './view-logs.component.scss'
})
export class ViewLogsComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private apiService = inject(ApiService);
  private cdr = inject(ChangeDetectorRef);

  // API URL
  API_URL = environment.apiUrl;

  // Input/Output properties
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() public schedulerId!: string;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() public merchantName!: string;
  readonly onClose = output<void>(); //NOSONAR

  // Modal state
  isModalOpen = true;
  isLoading = false;

  // Tab configuration
  tabs: TabConfig[] = [
    { key: 'daily', label: 'Daily' },
    { key: 'weekly', label: 'Weekly' },
    { key: 'monthly', label: 'Monthly' },
    { key: 'instant', label: 'Manual' }
  ];

  // Current active tab
  currentTab: string = 'daily';

  // Report arrays for each log type
  dailyReports: EmailLog[] = [];
  weeklyReports: EmailLog[] = [];
  monthlyReports: EmailLog[] = [];
  instantReports: EmailLog[] = [];

  // Pagination variables
  dailyCurrentPage: number = 1;
  weeklyCurrentPage: number = 1;
  monthlyCurrentPage: number = 1;
  instantCurrentPage: number = 1;
  itemsPerPage: number = 10;

  ngOnInit(): void {
    // Ensure modal is open and trigger change detection
    this.isModalOpen = true;
    this.cdr.detectChanges();
    
    // Load data with a small delay to ensure modal is fully rendered
    setTimeout(() => {
      this.loadAllReports();
    }, 100);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // Extract data from API response and sort by date (newest first)
  private extractData(response: any): EmailLog[] {
    let data: EmailLog[] = [];
    
    if (Array.isArray(response)) {
      data = response;
    } else if (response?.data) {
      data = Array.isArray(response.data) ? response.data : [];
    } else if (response?.logs) {
      data = Array.isArray(response.logs) ? response.logs : [];
    }
    
    // Sort by sentAt date in descending order (newest first)
    return data.sort((a, b) => {
      const dateA = new Date(a.sentAt);
      const dateB = new Date(b.sentAt);
      return dateB.getTime() - dateA.getTime();
    });
  }

  // Load all reports concurrently
  loadAllReports(): void {
    this.isLoading = true;

    forkJoin({
      daily: this.loadDailyReports(),
      weekly: this.loadWeeklyReports(),
      monthly: this.loadMonthlyReports(),
      instant: this.loadInstantReports()
    }).pipe(
      takeUntil(this.destroy$)
    ).subscribe({
      next: (results) => {
        this.dailyReports = this.extractData(results.daily);
        this.weeklyReports = this.extractData(results.weekly);
        this.monthlyReports = this.extractData(results.monthly);
        this.instantReports = this.extractData(results.instant);
        this.isLoading = false;
        
        // Force change detection to ensure UI updates
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading reports:', error);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  // Load Daily Reports
  loadDailyReports() {
    return this.apiService.get(`${this.API_URL}/base/email-logs/daily/${this.merchantName}`)
      .pipe(
        first(),
        catchError(error => {
          console.error('Error loading daily reports', error);
          return of([]);
        })
      );
  }

  // Load Weekly Reports
  loadWeeklyReports() {
    return this.apiService.get(`${this.API_URL}/base/email-logs/weekly/${this.merchantName}`)
      .pipe(
        first(),
        catchError(error => {
          console.error('Error loading weekly reports', error);
          return of([]);
        })
      );
  }

  // Load Monthly Reports
  loadMonthlyReports() {
    return this.apiService.get(`${this.API_URL}/base/email-logs/monthly/${this.merchantName}`)
      .pipe(
        first(),
        catchError(error => {
          console.error('Error loading monthly reports', error);
          return of([]);
        })
      );
  }

  // Load Instant Reports
  loadInstantReports() {
    return this.apiService.get(`${this.API_URL}/base/email-logs/instant/${this.merchantName}`)
      .pipe(
        first(),
        catchError(error => {
          console.error('Error loading instant reports', error);
          return of([]);
        })
      );
  }

  // Tab switching
  setTab(tab: string): void {
    this.currentTab = tab;
    this.cdr.detectChanges();
    
    // Debug log to see current data
    switch(tab) {
      case 'daily':
        break;
      case 'weekly':
        break;
      case 'monthly':
        break;
      case 'instant':
        break;
    }
  }

  // Utility method to truncate text
  truncateText(text: string, maxLength: number): string {
    if (!text) return 'N/A';
    return text.length > maxLength ? text.slice(0, maxLength) + '...' : text;
  }

  // Helper method to get email IDs from log (handles both emailIds and emailIDs)
  getEmailIds(log: EmailLog, isInstant: boolean): string[] {
    if (isInstant) {
      return log.emailIDs || log.emailIds || [];
    }
    return log.emailIds || [];
  }

  // ----------------------------
  // Pagination for Daily Reports
  // ----------------------------
  get paginatedDailyReports(): EmailLog[] {
    const start = (this.dailyCurrentPage - 1) * this.itemsPerPage;
    return this.dailyReports.slice(start, start + this.itemsPerPage);
  }

  onDailyPageChange(event: { page: number; pageSize: number }): void {
    this.dailyCurrentPage = event.page;
    if (event.pageSize) {
      this.itemsPerPage = event.pageSize;
    }
  }

  // ----------------------------
  // Pagination for Weekly Reports
  // ----------------------------
  get paginatedWeeklyReports(): EmailLog[] {
    const start = (this.weeklyCurrentPage - 1) * this.itemsPerPage;
    return this.weeklyReports.slice(start, start + this.itemsPerPage);
  }

  onWeeklyPageChange(event: { page: number; pageSize: number }): void {
    this.weeklyCurrentPage = event.page;
    if (event.pageSize) {
      this.itemsPerPage = event.pageSize;
    }
  }

  // ----------------------------
  // Pagination for Monthly Reports
  // ----------------------------
  get paginatedMonthlyReports(): EmailLog[] {
    const start = (this.monthlyCurrentPage - 1) * this.itemsPerPage;
    return this.monthlyReports.slice(start, start + this.itemsPerPage);
  }

  onMonthlyPageChange(event: { page: number; pageSize: number }): void {
    this.monthlyCurrentPage = event.page;
    if (event.pageSize) {
      this.itemsPerPage = event.pageSize;
    }
  }

  // ----------------------------
  // Pagination for Instant Reports
  // ----------------------------
  get paginatedInstantReports(): EmailLog[] {
    const start = (this.instantCurrentPage - 1) * this.itemsPerPage;
    return this.instantReports.slice(start, start + this.itemsPerPage);
  }

  onInstantPageChange(event: { page: number; pageSize: number }): void {
    this.instantCurrentPage = event.page;
    if (event.pageSize) {
      this.itemsPerPage = event.pageSize;
    }
  }

  // Modal handlers
  onModalClose(): void {
    this.isModalOpen = false;
    // TODO: The 'emit' function requires a mandatory void argument
    this.onClose.emit();
  }

  onCancel(): void {
    this.isModalOpen = false;
    // TODO: The 'emit' function requires a mandatory void argument
    this.onClose.emit();
  }
}
