import { Component, OnInit, ChangeDetectionStrategy, ChangeDetectorRef, viewChild } from '@angular/core';

import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { SftpSchedulerService, CronJob } from './services/sftp-scheduler.service';
import { JourneyDetailComponent } from './components/journey-detail/journey-detail.component';
import { VmsCardComponent } from '../shared/components/layout-components/vms-card/vms-card.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { TableColumn, TableRow, VmsTableComponent } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsFiltersComponent, FilterList } from '../shared/components/navigation-components/vms-filters/vms-filters.component';

@Component({
  selector: 'app-sftp-scheduler',
  standalone: true,
  imports: [
    FormsModule,
    ReactiveFormsModule,
    JourneyDetailComponent,
    VmsCardComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsTableComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    VmsFiltersComponent
],
  templateUrl: './sftp-scheduler.component.html',
  styleUrl: './sftp-scheduler.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SftpSchedulerComponent implements OnInit {
  // VMS Table Configuration
  cronJobsColumns: TableColumn[] = [
    { key: 'name', label: 'Job Name', width: '20%' },
    { key: 'job_date', label: 'Job Date', width: '18%' },
    { 
      key: 'status', 
      label: 'Status', 
      width: '15%',
      type: 'badge',
      // Keys match the displayed label; values map to vms-table .status-* classes
      badgeMapping: {
        colors: {
          'Pending': 'grey',
          'In Progress': 'blue',
          'Completed': 'green',
          'Failed': 'red',
          'Completed with Errors': 'orange'
        }
      }
    },
    { key: 'started_at', label: 'Started At', width: '22%' },
    { key: 'completed_at', label: 'Completed At', width: '25%' }
  ];

  cronJobsData: TableRow[] = [];
  allCronJobs: CronJob[] = [];

  // Table state
  isLoading = false;
  error: string | null = null;

  // Pagination
  currentPage = 1;
  pageSize = 10;
  totalRecords = 0;

  // Filters
  filters = {
    name: '',
    status: '',
    job_date_from: '',
    job_date_to: ''
  };

  selectedDateRange: any = null;
  maxDate = new Date();

  statusOptions = [
    { id: '', itemName: 'All' },
    { id: 'pending', itemName: 'Pending' },
    { id: 'in_progress', itemName: 'In Progress' },
    { id: 'completed', itemName: 'Completed' },
    { id: 'failed', itemName: 'Failed' },
    { id: 'completed_with_errors', itemName: 'Completed with Errors' }
  ];

  // Filter list for VMS filters component
  filterList: FilterList[] = [];

  // Modal state
  isJourneyModalOpen = false;
  selectedJob: CronJob | null = null;

  constructor(
    private sftpSchedulerService: SftpSchedulerService,
    private cdr: ChangeDetectorRef
  ) { }

  ngOnInit(): void {
    this.initializeFilters();
    this.loadPageData();
  }

  /**
   * Initialize filter list for VMS filters component
   */
  private initializeFilters(): void {
    this.filterList = [
      {
        label: 'Filter by Date',
        key: 'date',
        config: { type: 'date', range: true },
        data: []
      }
    ];
  }

  // Reference to vms-filters for programmatic reset
  readonly vmsFiltersRef = viewChild(VmsFiltersComponent);

  /**
   * Handle VMS filter changes
   */
  onVmsFilterChange(filterValues: Record<string, unknown>): void {
    // Handle date range filter
    if (filterValues['date'] && typeof filterValues['date'] === 'object') {
      const date = filterValues['date'] as { start: string; end: string };
      if (date.start && date.end) {
        // Convert date format from DD/MM/YYYY to YYYY-MM-DD
        this.filters.job_date_from = this.convertDateFormat(date.start);
        this.filters.job_date_to = this.convertDateFormat(date.end);
      } else {
        // Date was cleared
        this.filters.job_date_from = '';
        this.filters.job_date_to = '';
      }
    }
    // Trigger data load with updated filters (same as clicking Search button)
    this.applyFilters();
  }

  /**
   * Load page data from the backend (called by pagination)
   */
  loadPageData(): void {
    this.loadCronJobs();
  }

  /**
   * Load cron jobs from the backend
   */
  loadCronJobs(): void {
    this.isLoading = true;
    this.error = null;

    const apiStartTime = performance.now();

    this.sftpSchedulerService.getCronJobs(this.currentPage, this.pageSize, this.filters).subscribe({
      next: (response: any) => {
        const apiEndTime = performance.now();

        const transformStartTime = performance.now();
        this.allCronJobs = response.data || [];
        
        // Optimized data transformation
        this.cronJobsData = this.allCronJobs.map((job: CronJob) => ({
          id: job._id,
          name: job.name,
          job_date: this.formatDate(job.job_date),
          status: this.getStatusLabel(job.status),
          started_at: job.started_at ? this.formatDate(job.started_at) : '-',
          completed_at: job.completed_at ? this.formatDate(job.completed_at) : '-',
          _raw: job
        }));
        
        const transformEndTime = performance.now();
        
        this.totalRecords = response.total || 0;
        this.isLoading = false;
        
        const totalTime = transformEndTime - apiStartTime;
        
        // Trigger change detection
        this.cdr.markForCheck();
      },
      error: (err: any) => {
        this.error = err?.error?.message || 'Failed to load cron jobs';
        this.isLoading = false;
        console.error('[SFTP] Error loading cron jobs:', err);
      }
    });
  }

  /**
   * Format date for display (optimized with caching)
   */
  private dateFormatterCache = new Map<string, string>();
  
  formatDate(date: any): string {
    if (!date) return '-';
    
    const dateStr = typeof date === 'string' ? date : new Date(date).toISOString();
    
    // Check cache first
    if (this.dateFormatterCache.has(dateStr)) {
      return this.dateFormatterCache.get(dateStr) || '-';
    }
    
    const formatted = new Date(date).toLocaleDateString('en-US', { 
      year: 'numeric', 
      month: 'short', 
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
    
    // Cache the result
    this.dateFormatterCache.set(dateStr, formatted);
    return formatted;
  }

  /**
   * Get status label
   */
  getStatusLabel(status: string): string {
    const statusMap: { [key: string]: string } = {
      'pending': 'Pending',
      'in_progress': 'In Progress',
      'completed': 'Completed',
      'failed': 'Failed',
      'completed_with_errors': 'Completed with Errors'
    };
    return statusMap[status] || status;
  }

  /**
   * Open journey detail modal
   */
  openJourneyModal(job: CronJob): void {
    this.selectedJob = job;
    this.isJourneyModalOpen = true;
  }

  /**
   * Close journey detail modal
   */
  closeJourneyModal(): void {
    this.isJourneyModalOpen = false;
    this.selectedJob = null;
  }

  /**
   * Apply filters
   */
  applyFilters(): void {
    this.currentPage = 1;
    
    // Handle status filter - extract id from selected option if it's an object
    if (this.filters.status) {
      const statusValue = this.filters.status as any;
      if (typeof statusValue === 'object' && statusValue.id !== undefined) {
        this.filters.status = statusValue.id;
      }
    } else {
      this.filters.status = '';
    }
    
    this.cdr.detectChanges();
    this.loadCronJobs();
  }

  /**
   * Reset filters
   */
  resetFilters(): void {
    // Reset all filter values
    this.filters = {
      name: '',
      status: '',
      job_date_from: '',
      job_date_to: ''
    };
    
    // Reset date range
    this.selectedDateRange = null;
    
    // Reset page to 1
    this.currentPage = 1;
    
    // Clear vms-filters form controls so the UI resets visually
    this.vmsFiltersRef()?.resetFilters();
    
    // Trigger change detection
    this.cdr.detectChanges();
    
    // Load data with empty filters
    this.loadCronJobs();
  }

  /**
   * Convert date format from DD/MM/YYYY to YYYY-MM-DD
   */
  private convertDateFormat(dateString: string): string {
    if (!dateString) return '';
    const [day, month, year] = dateString.split('/');
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }

  /**
   * Handle pagination
   */
  onPageChange(event: { page: number; pageSize: number }): void {
    this.currentPage = event.page;
    this.pageSize = event.pageSize;
    this.loadCronJobs();
  }

  /**
   * Handle action clicked from table
   */
  onActionClicked(event: any): void {
    const job = event.row._raw;
    this.openJourneyModal(job);
  }
}
