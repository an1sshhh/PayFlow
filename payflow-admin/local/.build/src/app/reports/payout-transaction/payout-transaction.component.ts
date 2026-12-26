import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { interval, Subject, Subscription } from 'rxjs';
import { startWith, switchMap, takeUntil } from 'rxjs/operators';

// VMS Components
import { VmsButtonComponent } from '../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, ActionOption } from '../../shared/components/data-components/vms-table/vms-table.component';
import { VmsFiltersComponent, FilterList } from '../../shared/components/navigation-components/vms-filters/vms-filters.component';
import { VmsPaginationComponent } from '../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

// Services
import { ApiService } from '../../shared/services/api.service';
import { environment } from '../../../environments/environment';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';

@Component({
  selector: 'app-payout-transaction',
  standalone: true,
  imports: [
    FormsModule,
    RouterModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent
],
  templateUrl: './payout-transaction.component.html',
  styleUrl: './payout-transaction.component.scss',
  providers: [DatePipe]
})
export class PayoutTransactionComponent implements OnInit, OnDestroy {

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  // Filter model - matching old code structure
  search_filter = {
    from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
    to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
    status: '',
    merchant: '',
    acquirer: ''
  };

  // Data arrays - matching old code structure
  statuscodes: any[] = [];
  merchants: any[] = [];
  acquirers: any[] = [];
  reportsList: any[] = [];
  // Precomputed table rows (reportsList + derived statusDisplay/filter/canDownload).
  // Rebuilt whenever reportsList, formatType, currentlyDownloading, or
  // downloadInProgress changes, so the template binds a stable reference
  // instead of calling getTableData() every CD cycle.
  tableData: any[] = [];

  // Loading and pagination
  isLoading = true;
  isExport = false;

  // VMS Pagination properties
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  Math = Math;

  // Download management - ensure only one file download at a time
  currentlyDownloading: string | null = null;
  downloadInProgress = false;

  // Format type from old code
  formatType = 'csv';

  paginator = {
    page: 0,
    pageSize: 10,
    total: 0
  };

  filtermodel = {
    id: {},
    sortby: '_id',
    page: 0,
    pagesize: 10,
    sortdirection: -1,
  };

  // Subscription for auto-refresh
  timeInterval?: Subscription;

  // API URL
  API_URL = environment.apiUrl;

  // Table configuration
  tableColumns: TableColumn[] = [
    { key: 'createdAt', label: 'Download Date', type: 'date' },
    { key: 'filter', label: 'Filters', width: '400px' },
    { key: 'statusDisplay', label: 'Status', type: 'badge', width: '120px' }
  ];

  // Action options for VMS table
  tableOptions: ActionOption[] = [];

  // Filter list configuration for vms-filters
  filterList: FilterList[] = [];

  // Dropdown options for filters
  downloadFormatOptions = [
    { id: 'csv', itemName: 'CSV' },
    // { id: 'pdf', itemName: 'PDF' }
  ];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);

  constructor() {
    // Load dropdown data in constructor like the old code
    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'status_codes',
      fields: ['abbreviation', 'desc']
    }).subscribe({
      next: (data: any) => {
        this.statuscodes = data.data.items || [];
        this.cdr.detectChanges();
        this.checkAndInitializeFilters();
      },
      error: (err) => console.error('Error loading status codes:', err)
    });

    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'merchant',
      fields: ['mid', 'name', '_id']
    }).subscribe({
      next: (data: any) => {

        this.merchants = data.data.items || [];
        this.cdr.detectChanges();
        this.checkAndInitializeFilters();
      },
      error: (err) => console.error('Error loading merchants:', err)
    });

    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'acquirer',
      fields: ['code', 'name']
    }).subscribe({
      next: (data: any) => {
        this.acquirers = data.data.items || [];
        this.cdr.detectChanges();
        this.checkAndInitializeFilters();
      },
      error: (err) => console.error('Error loading acquirers:', err)
    });

    this.filtermodel = {
      id: {},
      sortby: '_id',
      page: 0,
      pagesize: 10,
      sortdirection: -1,
    };
  }

  ngOnInit(): void {
    this.simpleAccessService.getData("Reports", "Payout Transactions").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Export")) {
        this.tableOptions = [
          { label: 'Download', icon: 'download' }
        ];
        this.cdr.detectChanges();
      }
    });
    this.getPayoutReports();
    this.roleaccess();
    this.setupAutoRefresh();
    this.initializeFilterList();
  }

  ngOnDestroy(): void {
    if (this.timeInterval) {
      this.timeInterval.unsubscribe();
    }
  }

  // Role access method from old code - adapted for payout transactions
  roleaccess(): void {
    try {
      this.apiService.get(`${this.API_URL}/auth/get/header/access`).subscribe({
        next: (result: any) => {
          const roles = result || [];
          roles.forEach((access: any) => {
            if (access.title === "Reports") {
              access.submenu?.forEach((tr: any) => {
                if (tr.title === "Payout Transactions" && tr.access?.includes("Export")) {
                  this.isExport = true;
                }
              });
            }
          });
          this.cdr.detectChanges();
        },
        error: (err) => console.error('Error checking user access:', err)
      });
    } catch (err) {
      console.error('Error in roleaccess:', err);
    }
  }

  setupAutoRefresh(): void {
    this.timeInterval = interval(20000)
      .pipe(
        startWith(0),
        switchMap(() => {
          // Use the same paginated API call for auto-refresh
          const requestBody = {
            model: "payout_reports",
            filters: {},
            sortby: "createdAt",
            page: this.currentPage, // Convert to 0-based for API
            pagesize: this.paginator.pageSize,
            sortdirection: -1,
            fields: [],
            csv: "",
          };
          return this.apiService.post(`${this.API_URL}/base/filter`, requestBody);
        })
      ).subscribe({
        next: (res: any) => {
          if (res?.data) {
            this.reportsList = res.data.items || [];
            this.totalRecords = res.pagination?.totalItems || res.total || 0;
            this.paginator.total = this.totalRecords;

          }
          this.buildTableData();
          this.cdr.detectChanges();
        },
        error: (err) => console.error('Auto-refresh error:', err)
      });
  }

  generateReport(): void {
    let filter = '';
    Object.keys(this.search_filter).forEach((filt: string, index) => {
      const value = this.search_filter[filt as keyof typeof this.search_filter];
      if (index === 0) {
        if (value) {
          filter += `${filt}=${value}`;
        }
      } else {
        if (value) { // NOSONAR - Check to avoid appending empty filters
          filter += `&${filt}=${value}`;
        }
      }
    });

    // Reset to page 1 when generating new report
    this.currentPage = 1;
    this.paginator.page = 1;
    this.filtermodel.page = 0; // 0-based for API
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.apiService.get(`${this.API_URL}/base/payout_reports?${filter}`).subscribe({
      next: (data: any) => {
        if (data.data) {
          // Don't prepend to existing list, just refresh the paginated view

        }
        this.isLoading = false;
        // Refresh the paginated list after generating report
        this.getPayoutReports();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error generating report:', err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  getPayoutReports(): void {
    this.isLoading = true;

    // Create filter model for paginated API call similar to transactions component
    const requestBody = {
      model: "payout_reports",
      filters: {},
      sortby: "createdAt",
      page: this.currentPage, // Convert to 0-based for API
      pagesize: this.paginator.pageSize,
      sortdirection: -1,
      fields: [],
      csv: "",
    };

    // Use the paginated filter endpoint similar to transactions
    this.apiService.post(`${this.API_URL}/base/filter`, requestBody).subscribe({
      next: (data: any) => {
        this.isLoading = false;
        if (data?.data) {
          this.reportsList = data.data.items || [];
          // Handle total records from pagination response
          this.totalRecords = data.pagination?.totalItems || data.total || 0;
          this.totalPages = Math.ceil(this.totalRecords / this.paginator.pageSize);
          this.paginator.total = this.totalRecords;
        } else {
          this.reportsList = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.paginator.total = 0;
        }
        this.buildTableData();
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error fetching payout reports:', err);
        this.reportsList = [];
        this.totalRecords = 0;
        this.totalPages = 0;
        this.paginator.total = 0;
        this.isLoading = false;
        this.buildTableData();
        this.cdr.detectChanges();
      }
    });
  }

  // VMS Select Options for filters
  get statusOptions() {
    return [
      { id: '', itemName: 'All Statuses' },
      ...this.statuscodes.map(sts => ({ id: sts.abbreviation, itemName: sts.desc }))
    ];
  }

  get merchantOptions() {
    return [
      { id: '', itemName: 'All Merchants' },
      ...this.merchants.map(mrt => ({ id: mrt._id, itemName: mrt.name }))
    ];
  }

  get acquirerOptions() {
    return [
      { id: '', itemName: 'All Acquirers' },
      ...this.acquirers.map(acq => ({ id: acq.name, itemName: acq.name }))
    ];
  }

  get formatOptions() {
    return [
      { id: 'csv', itemName: 'CSV' },
      // { id: 'pdf', itemName: 'PDF' }
    ];
  }

  // onChange method from old code for proper date and filter handling
  onChange(value: any, type: string): void {
    if (type === 'from_date') {
      this.search_filter.from_date = this.datePipe.transform(value, 'yyyy-MM-dd');
    } else if (type === 'to_date') {
      this.search_filter.to_date = this.datePipe.transform(value, 'yyyy-MM-dd');
    } else if (type === 'document') {

      if (value === 'csv') {
        this.formatType = 'csv';
      }
      if (value === 'pdf') {
        this.formatType = 'pdf';
      }
      this.buildTableData(); // formatType feeds filter/statusDisplay
    } else {
      this.search_filter[type as keyof typeof this.search_filter] = value;
    }
  }

  // Reset method from old code
  onReset(): void {
    this.search_filter = {
      from_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
      to_date: this.datePipe.transform(new Date(), 'yyyy-MM-dd'),
      status: '',
      merchant: '',
      acquirer: ''
    };

    this.formatType = 'csv';
    this.buildTableData(); // formatType feeds filter/statusDisplay

    // Reset pagination to first page
    this.currentPage = 1;
    this.totalRecords = 0;
    this.totalPages = 0;

    this.paginator = {
      page: 1,
      pageSize: 10,
      total: 0
    };

    this.filtermodel = {
      id: {},
      sortby: '_id',
      page: 0,
      pagesize: 10,
      sortdirection: -1,
    };

    // Reinitialize filter list to clear any selected filters
    this.initializeFilterList();

    this.getPayoutReports();
  }

  // VMS Pagination handler - following transactions pattern
  onPageChange(event: { page: number; pageSize: number }): void {


    // Update paginator state
    this.currentPage = event.page;
    this.paginator.pageSize = event.pageSize;

    // Update filter model for API (keep current page 1-based, convert in API call)
    this.filtermodel.page = event.page - 1; // Convert to 0-based for API
    this.filtermodel.pagesize = event.pageSize;

    this.getPayoutReports();
  }

  // Legacy pagination method
  paginate(event: any): void {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.onPageChange(event.page);
  }

  // Download link method from old code - adapted for both CSV and PDF
  donwloadLink(fileName: string): string {


    if (!fileName) {
      console.error('No filename provided for download');
      return '';
    }

    const downloadUrl = `${this.API_URL}/base/get/file/${fileName}`;

    return downloadUrl;
  }

  // Method to handle download selection - ensures only one file at a time
  selectForDownload(filename: string): void {


    if (this.downloadInProgress) {

      alert('Another download is already in progress. Please wait for it to complete.');
      return;
    }

    this.currentlyDownloading = filename;
    this.downloadInProgress = true;
    this.buildTableData(); // statusDisplay/canDownload reflect the "Downloading" state

    this.cdr.detectChanges();

    // Simulate download completion after a delay
    setTimeout(() => {

      this.downloadInProgress = false;
      this.currentlyDownloading = null;
      this.buildTableData();
      this.cdr.detectChanges();
    }, 3000);
  }

  // Check if a specific file is currently being downloaded
  isFileDownloading(filename: string): boolean {
    return this.currentlyDownloading === filename;
  }

  // Check if any download is in progress
  isAnyDownloadInProgress(): boolean {
    return this.downloadInProgress;
  }

  // Handle VMS table actions with comprehensive logic
  onActionClicked(event: { option: ActionOption; row: any }): void {

    const { option, row } = event;

    if (option.label === 'Download') {
      // Check if file is ready for download
      if (row.status === 'INITIATED') {
        alert('File is still being processed. Please wait for processing to complete.');
        return;
      }

      if (row.status !== 'COMPLETED') {
        alert('File is not ready for download. Please check the status and try again.');
        return;
      }

      // Check if this specific file is being downloaded
      const fileName = this.formatType === 'csv' ? row.fileName : row.pdfPath;
      if (this.isFileDownloading(fileName)) {
        alert('This file is currently being downloaded. Please wait for it to complete.');
        return;
      }

      // Check if any other download is in progress
      if (this.downloadInProgress) {
        alert('Another download is already in progress. Please wait for it to complete.');
        return;
      }

      // All checks passed, proceed with download
      this.downloadFile(row);
    }
  }

  // Handle individual file download
  downloadFile(report: any): void {
    if (this.downloadInProgress) {
      alert('Another download is already in progress. Please wait for it to complete.');
      return;
    }

    if (report.status !== 'COMPLETED') {
      alert('File is not ready for download. Please wait for processing to complete.');
      return;
    }

    // Determine filename based on format type
    const fileName = this.formatType === 'csv' ? report.fileName : report.pdfPath;
    if (!fileName) {
      alert('File not available for the selected format.');
      return;
    }

    // Start download process
    this.selectForDownload(fileName);

    // Create download link and trigger download
    const downloadUrl = this.donwloadLink(fileName);

    if (!downloadUrl) {
      console.error('Failed to generate download URL');
      alert('Failed to generate download link. Please try again.');
      this.downloadInProgress = false;
      this.currentlyDownloading = null;
      this.buildTableData();
      return;
    }

    // Try multiple download methods for better compatibility
    try {
      // Method 1: Create temporary link and click
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.target = '_blank';
      link.download = fileName;
      link.style.display = 'none';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

    } catch (error) {
      console.error('Link click method failed:', error);
      // Method 2: Use window.open as fallback
      try {
        window.open(downloadUrl, '_blank');

      } catch (fallbackError) {
        console.error('Window.open method also failed:', fallbackError);
        alert('Failed to start download. Please try again or contact support.');
        this.downloadInProgress = false;
        this.currentlyDownloading = null;
        this.buildTableData();
      }
    }
  }

  // Transform data for VMS table
  // Rebuild the precomputed table rows. Call whenever reportsList, formatType,
  // currentlyDownloading, or downloadInProgress changes.
  private buildTableData(): void {
    this.tableData = this.reportsList.map(report => ({
      ...report,
      statusDisplay: this.getStatusDisplay(report),
      canDownload: report.status === 'COMPLETED' && !this.isAnyDownloadInProgress(),
      // Enhanced filter display to match old code format
      filter: this.formatType === 'csv'
        ? `${report.filter},File:${report.fileName}`
        : `${report.filter},File:${report.pdfPath}`
    }));
  }

  // Get status display for table
  getStatusDisplay(report: any): string {
    if (report.status === 'INITIATED') {
      return 'Processing';
    } else if (report.status === 'COMPLETED') {
      const fileName = this.formatType === 'csv' ? report.fileName : report.pdfPath;
      if (this.isFileDownloading(fileName)) {
        return 'Downloading';
      }
      return 'Ready';
    }
    return report.status || 'Unknown';
  }

  // TrackBy function for performance optimization
  trackByReportId(index: number, report: any): any {
    return report.id || report._id || index;
  }

  // Initialize filter list for vms-filters component
  initializeFilterList(): void {
    this.filterList = [
      {
        label: 'Status',
        key: 'status',
        config: { type: 'select', enableSearch: true },
        data: [
          { id: '', itemName: 'All Statuses' },
          ...this.statuscodes.map(sts => ({ id: sts.abbreviation, itemName: sts.desc }))
        ]
      },
      {
        label: 'Merchant',
        key: 'merchant',
        config: { type: 'select', enableSearch: true },
        data: [
          { id: '', itemName: 'All Merchants' },
          ...this.merchants.map(mrt => ({ id: mrt._id, itemName: mrt.name }))
        ]
      },
      {
        label: 'Acquirer',
        key: 'acquirer',
        config: { type: 'select', enableSearch: true },
        data: [
          { id: '', itemName: 'All Acquirers' },
          ...this.acquirers.map(acq => ({ id: acq.code, itemName: acq.name }))
        ]
      },
      {
        label: 'Download Format',
        key: 'downloadFormat',
        config: { type: 'select' },
        data: [
          { id: 'csv', itemName: 'CSV' },
          // { id: 'pdf', itemName: 'PDF' }
        ]
      },
      {
        label: 'Date Range',
        key: 'dateRange',
        config: { type: 'date' },
        data: []
      },
    ];
  }

  // Handle filter changes from vms-filters component
  onFilterChange(filterValues: any): void {


    // Update search_filter with new values
    if (filterValues.dateRange) {
      const dateRange = filterValues.dateRange;
      if (dateRange.start) {
        // Convert date format from DD/MM/YYYY to YYYY-MM-DD if needed
        const convertDateFormat = (dateString: string): string => {
          if (dateString.includes('/')) {
            const [day, month, year] = dateString.split('/');
            return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
          }
          return dateString; // Return as-is if already in correct format
        };

        this.search_filter.from_date = this.datePipe.transform(
          convertDateFormat(dateRange.start),
          'yyyy-MM-dd'
        );
      }
      if (dateRange.end) {
        const convertDateFormat = (dateString: string): string => { // NOSONAR - Function to convert date format
          if (dateString.includes('/')) {
            const [day, month, year] = dateString.split('/');
            return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
          }
          return dateString;
        };

        this.search_filter.to_date = this.datePipe.transform(
          convertDateFormat(dateRange.end),
          'yyyy-MM-dd'
        );
      }
    }

    // Handle status filter - can be null
    if (filterValues.status !== undefined) {
      this.search_filter.status = filterValues.status || '';
    }

    // Handle merchant filter - can be null
    if (filterValues.merchant !== undefined) {
      this.search_filter.merchant = filterValues.merchant?.id || '';
    }

    // Handle acquirer filter - can be null
    if (filterValues.acquirer !== undefined) {

      this.search_filter.acquirer = filterValues.acquirer?.id || '';
    }

    // Handle download format filter - can be null
    if (filterValues.downloadFormat !== undefined) {
      this.formatType = filterValues.downloadFormat?.id || 'csv';
    } else {
      this.formatType = 'csv'; // Default to CSV if not specified
    }
    this.buildTableData(); // formatType feeds filter/statusDisplay

    // Reset pagination when filters change
    this.currentPage = 1;
    this.paginator.page = 1;
    this.filtermodel.page = 0; // 0-based for API
    this.filtermodel.pagesize = this.paginator.pageSize;

    // Auto-generate report when filters change
    this.generateReport();
  }

  // Check if all dropdown data is loaded
  private checkAndInitializeFilters(): void {
    if (this.statuscodes.length > 0 && this.merchants.length > 0 && this.acquirers.length > 0) {
      this.initializeFilterList();
    }
  }
}
