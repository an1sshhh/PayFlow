import { Component, OnInit, ChangeDetectorRef, OnDestroy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { environment } from '../../environments/environment';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsFiltersComponent, FilterList } from '../shared/components/navigation-components/vms-filters/vms-filters.component';
import { VmsTableComponent, TableColumn, ActionOption } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { ApiService } from '../shared/services/api.service';
import moment from 'moment';
import { interval, Subscription } from 'rxjs';
import { startWith, switchMap } from 'rxjs/operators';

@Component({
  selector: 'app-sftp-scheduler-report',
  standalone: true,
  imports: [FormsModule, VmsButtonComponent, VmsToastComponent, VmsFiltersComponent, VmsTableComponent, VmsPaginationComponent, VmsModalComponent],
  templateUrl: './sftp-scheduler-report.component.html',
  styleUrls: ['./sftp-scheduler-report.component.scss'],
  providers: [DatePipe]
})
export class SftpSchedulerReportComponent implements OnInit, OnDestroy {
  selectedDate: Date | null = null;
  isLoading: boolean = false;
  isRefundLoading: boolean = false;
  isReportLoading: boolean = false;
  errorMessage: string = '';
  successMessage: string = '';
  maxDate: Date = new Date();
  minDate: Date | null = null;
  
  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';
  
  // Modal properties
  showInfoModal = false;

  // Date range properties
  dateRange: 'single' | 'range' = 'single';
  startDate: string = '';
  endDate: string = '';
  
  // Filter properties
  search_filter = {
    from_date: null as string | null,
    to_date: null as string | null,
    date: null as string | null
  };
  
  filterList: FilterList[] = [];
  
  // Download history properties
  reportsList: any[] = [];
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  pageSize = 10;
  
  // Download management
  currentlyDownloading: string | null = null;
  downloadInProgress = false;
  
  // Auto-refresh subscription
  timeInterval?: Subscription;
  
  // Table configuration
  tableColumns: TableColumn[] = [
    { key: 'createdAt', label: 'Download Date', type: 'date', width: '150px' },
    { key: 'filter', label: 'Filters', width: '300px' },
    { key: 'recordCount', label: 'Records', width: '100px' },
    // { key: 'merchantName', label: 'Merchant', width: '150px' },
    // { key: 'statusDisplay', label: 'Status', type: 'badge', width: '120px' },
    { key: 'fileName', label: 'File Name', width: '250px' }
  ];
  
  // tableOptions: ActionOption[] = [
  //   { label: 'Download', icon: 'download' }
  // ];
  
  API_URL = environment.apiUrl;

  constructor(
    private http: HttpClient,
    private cdr: ChangeDetectorRef,
    private apiService: ApiService,
    private datePipe: DatePipe
  ) {}

  ngOnInit(): void {
    // Set max date to today
    this.maxDate = new Date();
    
    // Initialize filters
    this.initializeFilters();
    
    // Load download history
    this.getReports();
    
    // Setup auto-refresh
    this.setupAutoRefresh();
  }
  
  ngOnDestroy(): void {
    if (this.timeInterval) {
      this.timeInterval.unsubscribe();
    }
  }
  
  onDateChange(date: Date): void {
    this.clearMessages();
    this.selectedDate = date;
  }
  
  clearMessages(): void {
    this.errorMessage = '';
    this.successMessage = '';
  }

  downloadReport(): void {
    // Check if we have either a single date or a date range
    const hasSingleDate = this.selectedDate && !this.search_filter.from_date;
    const hasDateRange = this.search_filter.from_date && this.search_filter.to_date;
    
    if (!hasSingleDate && !hasDateRange) {
      this.showErrorToast('Please select a date or date range');
      return;
    }

    this.isLoading = true;
    this.clearMessages();

    // Prepare request body based on selection type
    let requestBody: any;
    
    if (hasDateRange) {
      // Date range selected
      requestBody = {
        from_date: this.search_filter.from_date,
        to_date: this.search_filter.to_date
      };
    } else {
      // Single date selected
      const formattedDate = moment(this.selectedDate).format('YYYY-MM-DD');
      requestBody = { date: formattedDate };
    }

    this.http.post(
      `${environment.apiUrl}/base/sftp-scheduler-report/generate`,
      requestBody,
      {
        responseType: 'blob',
        observe: 'response'
      }
    ).subscribe({
      next: async (response) => {
        
        const blob = response.body;
        if (!blob) {
          this.isLoading = false;
          this.showErrorToast('Error: No data received from server');
          return;
        }

        // Check blob type and content-type header
        const contentType = response.headers.get('Content-Type') || blob.type;
        
        // Check if response is JSON (error response or encrypted response)
        if (contentType && contentType.includes('application/json')) {
          // This is a JSON response - could be an error
          try {
            const text = await blob.text();
            let responseObj = JSON.parse(text);
            
            // Check if response is encrypted (has 'data' field with encrypted string)
            // This happens if backend encryption middleware was not removed
            if (responseObj.data && typeof responseObj.data === 'string' && !responseObj.success) {
              try {
                // The response is encrypted - try to parse as base64 and decrypt
                // This is a fallback - ideally encryption middleware should be removed from the route
                const encryptedData = responseObj.data;
                // For now, just show a generic error since we can't decrypt without the proper keys
                this.isLoading = false;
                this.showErrorToast('Server returned encrypted error. Please contact support.');
                return;
              } catch (decryptError) {
                this.isLoading = false;
                this.showErrorToast('Failed to process server response. Please try again.');
                return;
              }
            }
            
            this.isLoading = false;
            
            // Check if this is an error response based on success field
            if (responseObj.success === false) {
              this.showErrorToast(responseObj.message || 'Failed to generate report. Please try again.');
              return;
            }
            
            // If success is not false but there's no CSV headers, it's likely an error
            if (!response.headers.get('X-Transaction-Count') && !response.headers.get('Content-Disposition')) {
              this.showErrorToast(responseObj.message || 'Failed to generate report. Please try again.');
              return;
            }
            
            // Otherwise, might be a successful response in JSON format (shouldn't happen but handle it)
            console.warn('Unexpected JSON success response');
            this.showErrorToast('Unexpected response format from server');
          } catch (e) {
            this.isLoading = false;
            this.showErrorToast('Failed to process server response. Please try again.');
          }
          return;
        }
        
        // This is a successful CSV file download        
        // Extract filename from Content-Disposition header
        const contentDisposition = response.headers.get('Content-Disposition');
        let filename = 'RewardsHub_Daily_redemption_Report.csv'; // Fallback filename
        
        if (contentDisposition) {
          const matches = /filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/.exec(contentDisposition);
          if (matches != null && matches[1]) {
            filename = matches[1].replace(/['"]/g, '');
          }
        } else {
          // Fallback: Generate filename based on filter if Content-Disposition is not available
          if (hasDateRange && this.search_filter.from_date && this.search_filter.to_date) {
            const endDate = moment(this.search_filter.to_date).add(1, 'day');
            filename = `RewardsHub_Daily_redemption_Report_${endDate.format('DDMMYYYY')}_Range_907_Vernost.csv`;
          } else if (this.selectedDate) {
            const fileDate = moment(this.selectedDate).add(1, 'day');
            filename = `RewardsHub_Daily_redemption_Report_${fileDate.format('DDMMYYYY')}_907_Vernost.csv`;
          }
        }

        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        // Some browsers require the link to be in the document to trigger download reliably.
        document.body.appendChild(link);
        link.click();
        // Clean up the DOM element immediately.
        document.body.removeChild(link);
        // Revoke the object URL after a short delay to ensure the download has started.
        setTimeout(() => {
          window.URL.revokeObjectURL(url);
        }, 1000);
        
        
        // Stop loading BEFORE showing toast
        this.isLoading = false;
        
        // Refresh the reports list to show the newly generated report
        this.getReports();
        
        // Show success toast
        this.showSuccessToast(`Report downloaded successfully!`);
        
      },
      error: async (error) => {
        
        this.isLoading = false;
        
        // Handle blob error responses (when responseType is 'blob')
        if (error.error instanceof Blob) {
          try {
            const text = await error.error.text();
            const errorObj = JSON.parse(text);
            
            // Check for success field and extract message
            if (errorObj.success === false && errorObj.message) {
              this.showErrorToast(errorObj.message);
            } else if (errorObj.message) {
              this.showErrorToast(errorObj.message);
            } else {
              this.showErrorToast(text || 'Failed to generate report. Please try again.');
            }
          } catch (e) {
            this.showErrorToast('Failed to generate report. Please try again.');
          }
          return;
        }
        
        // Handle JSON error responses
        let errorMsg = 'Error downloading report. Please try again.';
        
        // Try to extract message from error response based on success field
        if (error.error && typeof error.error === 'object') {
          if (error.error.success === false && error.error.message) {
            errorMsg = error.error.message;
          } else if (error.error.message) {
            errorMsg = error.error.message;
          }
        } else if (error.message) {
          errorMsg = error.message;
        } else {
          // Fallback to status-based messages
          switch (error.status) {
            case 400:
              errorMsg = 'Invalid request. Please check the selected date.';
              break;
            case 401:
              errorMsg = 'Unauthorized. Please login again.';
              break;
            case 404:
              errorMsg = 'No transactions found for the selected date.';
              break;
            case 500:
              errorMsg = 'Server error. Please try again later.';
              break;
            default:
              errorMsg = 'Failed to generate report. Please try again.';
          }
        }
        
        this.showErrorToast(errorMsg);
      },
      complete: () => {
        // Ensure loading is stopped in all cases
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  downloadRefundReport(): void {
    // Check if we have either a single date or a date range
    const hasSingleDate = this.selectedDate && !this.search_filter.from_date;
    const hasDateRange = this.search_filter.from_date && this.search_filter.to_date;
    
    if (!hasSingleDate && !hasDateRange) {
      this.showErrorToast('Please select a date or date range');
      return;
    }

    this.isRefundLoading = true;
    this.clearMessages();

    // Prepare request body based on selection type
    let requestBody: any;
    
    if (hasDateRange) {
      // Date range selected
      requestBody = {
        from_date: this.search_filter.from_date,
        to_date: this.search_filter.to_date
      };
    } else {
      // Single date selected
      const formattedDate = moment(this.selectedDate).format('YYYY-MM-DD');
      requestBody = { date: formattedDate };
    }

    this.http.post(
      `${environment.apiUrl}/base/sftp-refund-report/generate`,
      requestBody,
      {
        responseType: 'blob',
        observe: 'response'
      }
    ).subscribe({
      next: async (response) => { //NOSONAR - Handle refund report download response
        
        const blob = response.body;
        if (!blob) {
          this.isRefundLoading = false;
          this.showErrorToast('Error: No data received from server');
          return;
        }

        // Check blob type and content-type header
        const contentType = response.headers.get('Content-Type') || blob.type; //NOSONAR - Use blob type as fallback if header is missing
        
        // Check if response is JSON (error response)
        if (contentType?.includes('application/json')) { 
          try {
            const text = await blob.text();
            let responseObj = JSON.parse(text);
            
            this.isRefundLoading = false;
            
            // Check if this is an error response
            if (responseObj.success === false) {
              this.showErrorToast(responseObj.message || 'Failed to generate refund report. Please try again.');
              return;
            }
            
            // Otherwise, might be a successful response in JSON format
            console.warn('Unexpected JSON success response');
            this.showErrorToast('Unexpected response format from server');
          } catch (e) {
            this.isRefundLoading = false;
            this.showErrorToast('Failed to process server response. Please try again.');
          }
          return;
        }
        
        // This is a successful CSV/Excel file download        
        // Extract filename from Content-Disposition header
        const contentDisposition = response.headers.get('Content-Disposition');
        let filename = 'Refund_Report.csv'; // Fallback filename
        
        if (contentDisposition) {
          const matches = /filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/.exec(contentDisposition);
          if (matches?.[1]) {
            filename = matches[1].replace(/['"]/g, '');
          }
        } else { //NOSONAR
          // Fallback: Generate filename based on filter
          if (hasDateRange && this.search_filter.from_date && this.search_filter.to_date) { //NOSONAR
            const endDate = moment(this.search_filter.to_date).add(1, 'day');
            filename = `Refund_Report_${endDate.format('DDMMYYYY')}_Range.csv`;
          } else if (this.selectedDate) {
            const fileDate = moment(this.selectedDate).add(1, 'day');
            filename = `Refund_Report_${fileDate.format('DDMMYYYY')}.csv`;
          }
        }

        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => {
          window.URL.revokeObjectURL(url);
        }, 1000);
        
        // Stop loading BEFORE showing toast
        this.isRefundLoading = false;
        
        // Refresh the reports list
        this.getReports();
        
        // Show success toast
        this.showSuccessToast(`Refund report downloaded successfully!`);
        
      },
      error: async (error) => { //NOSONAR - Handle errors for refund report download
        
        this.isRefundLoading = false;
        
        // Handle blob error responses
        if (error.error instanceof Blob) { //NOSONAR - Check if error response is a Blob (when responseType is 'blob')
          try {
            const text = await error.error.text();
            const errorObj = JSON.parse(text);
            
            if (errorObj.success === false && errorObj.message) {
              this.showErrorToast(errorObj.message);
            } else if (errorObj.message) {
              this.showErrorToast(errorObj.message);
            } else {
              this.showErrorToast(text || 'Failed to generate refund report. Please try again.');
            }
          } catch (e) {
            this.showErrorToast('Failed to generate refund report. Please try again.');
          }
          return;
        }
        
        // Handle JSON error responses
        let errorMsg = 'Error downloading refund report. Please try again.';
        
        if (error.error && typeof error.error === 'object') {
        if (error.error.success === false && error.error.message) { //NOSONAR
            errorMsg = error.error.message; //NOSONAR
          } else if (error.error.message) { //NOSONAR
            errorMsg = error.error.message; //NOSONAR
          }
        } else if (error.message) {
          errorMsg = error.message;
        } else {
          switch (error.status) {
            case 400:
              errorMsg = 'Invalid request. Please check the selected date.';
              break;
            case 401:
              errorMsg = 'Unauthorized. Please login again.';
              break;
            case 404:
              errorMsg = 'No refund transactions found for the selected date.';
              break;
            case 500:
              errorMsg = 'Server error. Please try again later.';
              break;
            default:
              errorMsg = 'Failed to generate refund report. Please try again.';
          }
        }
        
        this.showErrorToast(errorMsg);
      },
      complete: () => {
        // Ensure loading is stopped in all cases
        this.isRefundLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'success';
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'error';
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }
  
  // Open info modal
  openInfoModal(): void {
    this.showInfoModal = true;
    this.cdr.detectChanges();
  }
  
  // Close info modal
  closeInfoModal(): void {
    this.showInfoModal = false;
    this.cdr.detectChanges();
  }
  
  // Initialize filters for date range selection
  initializeFilters(): void {
    this.filterList = [
      {
        label: 'Date Range',
        key: 'date',
        config: { 
          type: 'date',
          range: true,  // Enable date range selection
          maxDate: new Date(),  // Prevent future date selection
          allowSameDateRange: true  // Allow selecting same date for from/to (single day report)
        },
        data: []
      }
    ];
    this.cdr.detectChanges();
  }
  
  // Handle filter changes from VMS filters
  onVmsFilterChange(filterValues: Record<string, unknown>): void {
    this.handleDateFilter(filterValues['date']);
    this.cdr.detectChanges();
  }
  
  private handleDateFilter(dateFilter: unknown): void {
    if (!dateFilter || typeof dateFilter !== 'object') {
      this.search_filter.from_date = null;
      this.search_filter.to_date = null;
      this.selectedDate = null;
      return;
    }

    const dateObj = dateFilter as { start?: string; end?: string };

    if (dateObj.start) {
      this.startDate = dateObj.start;
      const startDateObj = this.parseDate(dateObj.start);
      this.search_filter.from_date = this.datePipe.transform(startDateObj, 'yyyy-MM-dd');
      this.selectedDate = startDateObj;
    }

    if (dateObj.end) {
      this.endDate = dateObj.end;
      const endDateObj = this.parseDate(dateObj.end);
      this.search_filter.to_date = this.datePipe.transform(endDateObj, 'yyyy-MM-dd');
    }
  }
  
  // Parse date helper
  private parseDate(dateString: any): Date {
    if (!dateString) {
      return new Date();
    }

    if (dateString instanceof Date) {
      return dateString;
    }

    const dateStr = String(dateString);

    if (dateStr.includes('-') && dateStr.match(/^\d{4}-\d{2}-\d{2}/)) {
      return new Date(dateStr);
    }

    if (dateStr.includes('/')) {
      const parts = dateStr.split('/');
      if (parts.length === 3) {
        const day = parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10) - 1;
        const year = parseInt(parts[2], 10);
        return new Date(year, month, day);
      }
    }

    const fallbackDate = new Date(dateStr);
    if (isNaN(fallbackDate.getTime())) {
      console.error("Invalid date string:", dateStr);
      return new Date();
    }

    return fallbackDate;
  }
  
  // Setup auto-refresh for download history
  setupAutoRefresh(): void {
    this.timeInterval = interval(20000)
      .pipe(
        switchMap(() => {
          return this.apiService.post(`${this.API_URL}/base/sftp-reports/list`, {
            page: this.currentPage,
            pagesize: this.pageSize
          });
        })
      ).subscribe({
        next: (res: any) => {
          if (res && res.items) {
            this.reportsList = res.items || [];
            this.totalRecords = res.pagination?.totalItems || res.total || 0;
            this.totalPages = res.pagination?.totalPages || Math.ceil(this.totalRecords / this.pageSize);
            this.cdr.detectChanges();
          }
        },
        error: (err) => {
          console.error('Auto-refresh error:', err);
        }
      });
  }
  
  // Get reports list
  getReports(): void {
    this.isReportLoading = true;

    this.apiService.post(`${this.API_URL}/base/sftp-reports/list`, {
      page: this.currentPage,
      pagesize: this.pageSize
    }).subscribe({
      next: (data: any) => {
        if (data?.items) {
          this.reportsList = data.items || [];
          this.totalRecords = data.pagination?.totalItems || data.total || 0;
          this.totalPages = data.pagination?.totalPages || Math.ceil(this.totalRecords / this.pageSize);
        } else {
          this.reportsList = [];
          this.totalRecords = 0;
          this.totalPages = 0;
        }
        this.isReportLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error fetching reports:', err);
        this.isReportLoading = false;
        this.cdr.detectChanges();
      }
    });
  }
  
  // Handle pagination
  onPageChange(event: any): void {
    if (typeof event === 'object' && event !== null) {
      // Check if pageSize has changed
      if (event.pageSize && event.pageSize !== this.pageSize) {
        this.pageSize = event.pageSize;
        this.currentPage = 1; // Reset to page 1 only when page size changes
      } else if (event.page) {
        // Just changing page, not page size
        this.currentPage = event.page;
      }
    } else if (typeof event === 'number') {
      // Direct page number
      this.currentPage = event;
    }
    
    this.getReports();
  }
  
  // Get table data with status display
  getTableData(): any[] {
    return this.reportsList.map(report => ({
      ...report,
      statusDisplay: this.getStatusDisplay(report),
      canDownload: report.status === 'COMPLETED' && !this.isAnyDownloadInProgress()
    }));
  }
  
  // Get status display
  getStatusDisplay(report: any): string {
    if (report.status === 'INITIATED' || report.status === 'PROCESSING') {
      return 'Processing';
    } else if (report.status === 'COMPLETED') {
      if (this.isFileDownloading(report.fileName)) {
        return 'Downloading';
      }
      return 'Ready';
    } else if (report.status === 'FAILED') {
      return 'Failed';
    }
    return report.status || 'Unknown';
  }
  
  // Handle table action clicks
  onActionClicked(event: { option: ActionOption; row: any }): void {
    const { option, row } = event;

    if (option.label === 'Download') {
      if (row.status === 'INITIATED' || row.status === 'PROCESSING') {
        this.showErrorToast('File is still being processed. Please wait for processing to complete.');
        return;
      }

      if (row.status !== 'COMPLETED') {
        this.showErrorToast('File is not ready for download. Please check the status and try again.');
        return;
      }

      if (this.isFileDownloading(row.fileName)) {
        this.showErrorToast('This file is currently being downloaded. Please wait for it to complete.');
        return;
      }

      if (this.downloadInProgress) {
        this.showErrorToast('Another download is already in progress. Please wait for it to complete.');
        return;
      }

      this.downloadFile(row);
    }
  }
  
  // Download file from history
  downloadFile(report: any): void {
    if (this.downloadInProgress) {
      this.showErrorToast('Another download is already in progress. Please wait for it to complete.');
      return;
    }

    if (report.status !== 'COMPLETED') {
      this.showErrorToast('File is not ready for download. Please wait for processing to complete.');
      return;
    }

    this.selectForDownload(report.fileName);

    const downloadUrl = `${this.API_URL}/base/get/file/${report.fileName}`;

    try {
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.target = '_blank';
      link.download = report.fileName;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (error) {
      console.error('Download failed:', error);
      this.showErrorToast('Failed to start download. Please try again.');
      this.downloadInProgress = false;
      this.currentlyDownloading = null;
    }
  }
  
  // Select file for download
  selectForDownload(filename: string): void {
    this.currentlyDownloading = filename;
    this.downloadInProgress = true;
    this.cdr.detectChanges();

    setTimeout(() => {
      this.downloadInProgress = false;
      this.currentlyDownloading = null;
      this.cdr.detectChanges();
    }, 3000);
  }
  
  // Check if file is downloading
  isFileDownloading(filename: string): boolean {
    return this.currentlyDownloading === filename;
  }
  
  // Check if any download is in progress
  isAnyDownloadInProgress(): boolean {
    return this.downloadInProgress;
  }
  
  // Reset filters
  onReset(): void {
    this.search_filter = {
      from_date: null,
      to_date: null,
      date: null
    };
    this.startDate = '';
    this.endDate = '';
    
    // Set default date to today
    // this.selectedDate = new Date();
    
    this.currentPage = 1;
    this.initializeFilters();
    this.getReports();
  }
}
