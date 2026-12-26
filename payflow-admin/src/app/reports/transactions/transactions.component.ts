import { Component, OnInit, OnDestroy, AfterViewInit, inject, ChangeDetectorRef } from '@angular/core';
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
  selector: 'app-transactions',
  standalone: true,
  imports: [
    FormsModule,
    RouterModule,
    VmsButtonComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent
],
  templateUrl: './transactions.component.html',
  styleUrl: './transactions.component.scss',
  providers: [DatePipe]
})
export class TransactionsComponent implements OnInit, OnDestroy, AfterViewInit {

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  // Filter model - matching old code structure
  search_filter = {
    from_date: null as string | null,
    to_date: null as string | null,
    status: '',
    merchant: '',
    acquirer: '',
    fileName: 'csv'
  };

  // Data arrays - matching old code structure
  statuscodes: any[] = [];
  merchants: any[] = [];
  acquirers: any[] = [];
  reportsList: any[] = [];
  // Precomputed table rows (reportsList + derived statusDisplay/canDownload).
  // Rebuilt whenever reportsList, currentlyDownloading, or downloadInProgress
  // changes, so the template binds a stable reference instead of calling
  // getTableData() every CD cycle.
  tableData: any[] = [];

  // Loading and pagination
  isLoading = true;
  isExport = false;
  roles: any; // Added to match old code

  // Pagination properties following card-token pattern
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Math utility for template
  Math = Math;

  // Download management - ensure only one file download at a time
  currentlyDownloading: string | null = null;
  downloadInProgress = false;

  // Date validation properties from old code
  formatType = 'csv';
  startDate = '';
  endDate = '';
  difference: any;
  diffInDays: any;

  paginator = {
    page: 1,
    pageSize: 10,
    total: 100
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

  // VMS Filters Configuration
  filterList: FilterList[] = [];
  private loadingCounter = 0;
  private readonly totalApiCalls = 3;

  // Table configuration
  tableColumns: TableColumn[] = [
    { key: 'createdAt', label: 'Download Date', type: 'date' },
    { key: 'filter', label: 'Filters', width: '400px' },
    { key: 'statusDisplay', label: 'Status', type: 'badge', width: '120px' }
  ];

  // Action options for VMS table - always show download option
  tableOptions: ActionOption[] = [
    { label: 'Download', icon: 'download' }
  ];

  // Dropdown options for filters
  downloadFormatOptions = [
    { id: 'csv', itemName: 'CSV' },
    { id: 'pdf', itemName: 'PDF' }
  ];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  exportAccess: boolean = false;

  constructor() {
    // Load dropdown data in constructor like the old code
    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'status_codes',
      fields: ['abbreviation', 'desc']
    }).subscribe({
      next: (data: any) => {
        this.statuscodes = data.data.items || [];
        this.checkAllDataLoaded();
      },
      error: (err) => console.error('Error loading status codes:', err)
    });

    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'merchant',
      fields: ['mid', 'name']
    }).subscribe({
      next: (data: any) => {
        this.merchants = data.data.items || [];
        this.checkAllDataLoaded();
      },
      error: (err) => console.error('Error loading merchants:', err)
    });

    this.apiService.post(`${this.API_URL}/base/list`, {
      model: 'acquirer',
      fields: ['code', 'name']
    }).subscribe({
      next: (data: any) => {
        this.acquirers = data.data.items || [];
        this.checkAllDataLoaded();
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

  // Check if all data is loaded and initialize filters
  private checkAllDataLoaded(): void {
    this.loadingCounter++;
    if (this.loadingCounter >= this.totalApiCalls) {
      this.initializeFilters();
    }
  }

  ngOnInit(): void {
    this.getReports();
    this.roleaccess();
    this.setupAutoRefresh();
  }

  ngOnDestroy(): void {
    if (this.timeInterval) {
      this.timeInterval.unsubscribe();
    }
    this.destroy$.next();
    this.destroy$.complete();
  }

  // Added for compatibility with old code structure (not needed for VMS)
  ngAfterViewInit(): void {  //NOSONAR
    // VMS components don't need KTLayoutExamples initialization
    // This is kept for structural compatibility with old code
  }

  // Role access method from old code - exact implementation
  roleaccess(): void {
    try {
      this.apiService.get(`${this.API_URL}/auth/get/header/access`).subscribe({
        next: (result: any) => {
          this.roles = result;
          this.roles.forEach((access: any) => {
            if (access.title === "Reports") {
              access.submenu?.forEach((tr: any) => {
                if (tr.title === "Transactions" && tr.access?.includes("Export")) {
                  this.isExport = true;
                }
              });
            }
          });
          this.cdr.detectChanges();
        },
        error: (err) => {

        }
      });
    } catch (err) { //NOSONAR

    }
  }

  setupAutoRefresh(): void {
    this.timeInterval = interval(20000)
      .pipe(
        startWith(0),
        switchMap(() => {
          return this.apiService.post(`${this.API_URL}/base/reports/list`, this.filtermodel);
        })
      ).subscribe({
        next: (res: any) => {
          this.reportsList = res.items || [];
          this.buildTableData();
          this.cdr.detectChanges();
        },
        error: (err) => console.error('Auto-refresh error:', err)
      });
  }

  generateReport(): void {
    if (!this.validateDateRange()) {
      return;
    }

    let filter = '';
    Object.keys(this.search_filter).forEach((filt: string, index) => {
      const value = this.search_filter[filt as keyof typeof this.search_filter];
      if (index === 0) {
        if (value) {
          filter += `${filt}=${value}`;
        }
        return;
      }
      if (value) {
        filter += `&${filt}=${value}`;
      }
      return; // NOSONAR
    });


    this.apiService.get(`${this.API_URL}/base/reports?${filter}`).subscribe({
      next: (data: any) => {
        if (data.data) {
          this.reportsList = [data.data, ...this.reportsList];
          this.buildTableData();
          // Reset to page 1 when new report is generated
          this.currentPage = 1;
          this.getReports(); // Refresh the paginated list
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error generating report:', err);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  getReports(): void {
    this.isLoading = true;

    // Set current page for API call following card-token pattern (convert to 0-based)
    this.filtermodel.page = this.currentPage;
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.apiService.post(`${this.API_URL}/base/reports/list`, this.filtermodel).subscribe({
      next: (data: any) => {
        if (data?.items) {
          this.reportsList = data.items || [];
          this.totalRecords = data.pagination?.totalItems || data.total || 0;
          this.totalPages = data.pagination?.totalPages || Math.ceil(this.totalRecords / this.filtermodel.pagesize);
          this.currentPage = data.pagination?.currentPage || this.currentPage;
          this.paginator.total = this.totalRecords;
        } else {
          this.reportsList = [];
          this.totalRecords = 0;
          this.totalPages = 0;
        }
        this.buildTableData();

        // Check access and set export permission
        this.simpleAccessService.getData("Reports", "Transactions").pipe(takeUntil(this.destroy$)).subscribe(accessData => {
          this.exportAccess = !!accessData?.access?.includes("View");
          // Always show table options - the action handler will manage permissions
          this.tableOptions = [
            { label: 'Download', icon: 'download' }
          ];
          this.cdr.detectChanges();
        });
      },
      error: (err) => {
        console.error('Error fetching reports:', err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  // onChange method from old code for proper date and filter handling
  onChange(value: any, type: string): void {
    this.search_filter[type as keyof typeof this.search_filter] = value;

    if (type === 'fileName') {

      if (value === 'csv') {
        this.formatType = 'csv';
        this.search_filter[type] = value;
      }
      if (value === 'pdf') {
        this.formatType = 'pdf';
        this.search_filter[type] = value;
      }
    }

    if (type === 'from_date') {
      this.startDate = this.search_filter.from_date ?? '';
      // Parse the date properly before transforming
      const dateObj = this.parseDate(value);
      this.search_filter[type] = this.datePipe.transform(dateObj, 'yyyy-MM-dd');
    }

    if (type === 'to_date') {
      this.endDate = this.search_filter.to_date ?? '';
      // Parse the date properly before transforming
      const dateObj = this.parseDate(value);
      this.search_filter[type] = this.datePipe.transform(dateObj, 'yyyy-MM-dd');
    }

    // Date validation from old code
    if (this.startDate !== '' && this.startDate !== 'Invalid Date' &&
      this.endDate !== '' && this.endDate !== 'Invalid Date') {
      // Parse the dates properly for validation
      const startDateForValidation = this.parseDate(this.startDate);
      const endDateForValidation = this.parseDate(this.endDate);
      let date_diff = this.getMonthDifference(startDateForValidation, endDateForValidation);

      if (date_diff.status === false) {
        alert(date_diff.msg); // Using alert to match old code behavior (could be replaced with toastr)
      }
    }
  }

  // Date validation method from old code - exact implementation
  getMonthDifference(startDate: Date, endDate: Date): { status: boolean; msg: string } {

    this.difference = new Date(endDate.getTime() - startDate.getTime());
    this.diffInDays = this.difference.getTime() / (1000 * 60 * 60 * 24);

    if (this.diffInDays > 31) {
      return {
        status: false,
        msg: 'days should not be greater than 31'
      };
    } else {
      return {
        status: true,
        msg: 'days lesser than 31'
      };
    }
  }

  // Helper method to parse DD/MM/YYYY date format from VMS filters
  parseDate(dateString: any): Date {

    if (!dateString) {

      return new Date();
    }

    // Try to parse as Date object if it's already a Date
    if (dateString instanceof Date) {

      return dateString;
    }

    // Convert to string for processing
    const dateStr = String(dateString);

    // Check if it's already in ISO format (YYYY-MM-DD)
    if (dateStr.includes('-') && dateStr.match(/^\d{4}-\d{2}-\d{2}/)) { // NOSONAR

      return new Date(dateStr);
    }

    // Parse DD/MM/YYYY format (common from VMS date picker)
    if (dateStr.includes('/')) {
      const parts = dateStr.split('/');
      if (parts.length === 3) {
        const day = parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10) - 1; // Month is 0-indexed
        const year = parseInt(parts[2], 10);
        const parsedDate = new Date(year, month, day);

        return parsedDate;
      }
    }

    // Fallback: try to parse as-is

    const fallbackDate = new Date(dateStr);

    // Check if the parsed date is valid
    if (isNaN(fallbackDate.getTime())) {
      console.error("Invalid date string:", dateStr);
      return new Date(); // Return current date as fallback
    }

    return fallbackDate;
  }

  validateDateRange(): boolean {
    // Date range validation removed - allow any date range
    return true;
  }

  // Reset method updated for VMS filters - matching old code behavior
  onReset(): void {
    // Reset search filter - exact structure from old code
    this.search_filter = {
      from_date: null,
      to_date: null,
      status: '',
      merchant: '',
      acquirer: '',
      fileName: 'csv'
    };

    // Reset date validation properties
    this.startDate = '';
    this.endDate = '';
    this.formatType = 'csv';

    // Reset pagination following card-token pattern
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
      page: 1,
      pagesize: 10,
      sortdirection: -1,
    };

    // Reinitialize VMS filters to reset their state
    this.initializeFilters();

    this.getReports();
  }

  // Pagination method following card-token pattern
  onPageChange(event: any): void {

    // Handle both page and pageSize changes like working transactions component
    if (typeof event === 'object' && event !== null) {
      const oldPageSize = this.paginator.pageSize;

      // Update paginator state
      this.currentPage = event.page;
      if (event.pageSize && event.pageSize !== oldPageSize) {
        // Page size changed, reset to first page
        this.paginator.pageSize = event.pageSize;
        this.currentPage = 1;
      } else if (event.pageSize) {
        this.paginator.pageSize = event.pageSize;
      }
    } else {
      // Handle simple page number
      const page = typeof event === 'number' ? event : event; // NOSONAR
      this.currentPage = page;
    }

    this.getReports();
  }

  sort(event: any): void {
    this.filtermodel.sortby = event;
    this.getReports();
  }

  // Download link method from old code - exact implementation
  downloadLink(filename: string): string {


    if (!filename) {
      console.error('No filename provided for download');
      return '';
    }

    let filetype = filename.split('.')[1];

    if (filetype === 'pdf') {
      return `${this.API_URL}/base/get/pdfreport/${filename}`;
    } else {
      return `${this.API_URL}/base/get/file/${filename}`;
    }
  }

  // Alias method to match old code naming convention
  donwloadLink1(filename: string): string {

    let filetype = filename.split('.')[1];

    if (filetype === 'pdf') {
      return `${this.API_URL}/base/get/pdfreport/${filename}`;
    } else {
      return `${this.API_URL}/base/get/file/${filename}`;
    }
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
    // In a real scenario, you might track actual download completion
    setTimeout(() => {

      this.downloadInProgress = false;
      this.currentlyDownloading = null;
      this.buildTableData();
      this.cdr.detectChanges();
    }, 3000); // 3 second delay to simulate download
  }

  // Check if a specific file is currently being downloaded
  isFileDownloading(filename: string): boolean {
    return this.currentlyDownloading === filename;
  }

  // Check if any download is in progress
  isAnyDownloadInProgress(): boolean {
    return this.downloadInProgress;
  }

  // Handle download link click
  onDownloadClick(filename: string, event: Event): void {
    if (this.downloadInProgress && this.currentlyDownloading !== filename) {
      event.preventDefault();
      alert('Another download is already in progress. Please wait for it to complete.');
      return;
    }

    if (!this.downloadInProgress) {
      this.selectForDownload(filename);
    }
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
      if (this.isFileDownloading(row.fileName)) {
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

  // Handle individual file download - simplified approach
  downloadFile(report: any): void {


    if (this.downloadInProgress) {
      alert('Another download is already in progress. Please wait for it to complete.');
      return;
    }

    if (report.status !== 'COMPLETED') {
      alert('File is not ready for download. Please wait for processing to complete.');
      return;
    }

    // Start download process
    this.selectForDownload(report.fileName);

    // Create download link and trigger download
    const downloadUrl = this.downloadLink(report.fileName);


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
      link.download = report.fileName;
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

  // Transform data for VMS table - add custom status and action handling
  // Rebuild the precomputed table rows. Call whenever reportsList,
  // currentlyDownloading, or downloadInProgress changes.
  private buildTableData(): void {
    this.tableData = this.reportsList.map(report => ({
      ...report,
      statusDisplay: this.getStatusDisplay(report),
      canDownload: report.status === 'COMPLETED' && !this.isAnyDownloadInProgress()
    }));
  }

  // Get status display for table
  getStatusDisplay(report: any): string {
    if (report.status === 'INITIATED') {
      return 'Processing';
    } else if (report.status === 'COMPLETED') {
      if (this.isFileDownloading(report.fileName)) {
        return 'Downloading';
      }
      return 'Ready';
    }
    return report.status || 'Unknown';
  }

  // Get download label for tooltip
  getDownloadLabel(report: any): string {
    if (!this.exportAccess) {
      return 'No Permission';
    }
    if (report.status === 'INITIATED' || report.status === 'PROCESSING') {
      return 'Processing';
    }
    if (report.status === 'COMPLETED') {
      if (this.isFileDownloading(report.fileName)) {
        return 'Downloading';
      }
      return 'Download';
    }
    return 'Not Available';
  }

  // Check if file can be downloaded
  canDownloadFile(report: any): boolean {
    return this.exportAccess &&
      report.status === 'COMPLETED' &&
      !this.isFileDownloading(report.fileName) &&
      !this.downloadInProgress;
  }

  // Get download tooltip message
  getDownloadTooltip(report: any): string {
    if (!this.exportAccess) {
      return 'You do not have permission to download files';
    }
    if (report.status === 'INITIATED' || report.status === 'PROCESSING') {
      return 'File is being processed, please wait';
    }
    if (report.status === 'COMPLETED') {
      if (this.isFileDownloading(report.fileName)) {
        return 'File is currently being downloaded';
      }
      if (this.downloadInProgress) {
        return 'Another download is in progress, please wait';
      }
      return `Click to download ${report.fileName}`;
    }
    return 'File is not available for download';
  }

  // Get download button HTML for display in table
  getDownloadButtonHtml(report: any): string {
    const canDownload = this.canDownloadFile(report);
    const tooltip = this.getDownloadTooltip(report);

    if (!this.exportAccess) {
      return `<span class="download-disabled" title="${tooltip}">🔒</span>`;
    }

    if (report.status === 'INITIATED' || report.status === 'PROCESSING') {
      return `<span class="download-processing" title="${tooltip}">⏱️</span>`;
    }

    if (report.status === 'COMPLETED') {
      if (this.isFileDownloading(report.fileName)) {
        return `<span class="download-loading" title="${tooltip}">🔄</span>`;
      }
      if (canDownload) {
        return `<button class="download-btn" title="${tooltip}" onclick="window.downloadReport('${report._id}')">📥</button>`;
      } else {
        return `<span class="download-disabled" title="${tooltip}">📥</span>`;
      }
    }

    return `<span class="download-unavailable" title="${tooltip}">❌</span>`;
  }

  // Get simple download text for table display
  getDownloadText(report: any): string {
    if (!this.exportAccess) {
      return '🔒 No Permission';
    }

    if (report.status === 'INITIATED' || report.status === 'PROCESSING') {
      return '⏱️ Processing';
    }

    if (report.status === 'COMPLETED') {
      if (this.isFileDownloading(report.fileName)) {
        return '🔄 Downloading';
      }
      if (this.canDownloadFile(report)) {
        return '📥 Ready to Download';
      } else {
        return '⏸️ Please Wait';
      }
    }

    return '❌ Not Available';
  }

  // TrackBy function for performance optimization
  trackByReportId(index: number, report: any): any {
    return report.id || report._id || index;
  }

  // Debug method to test download URLs
  testDownloadUrl(report: any): void {
    const url = this.downloadLink(report.fileName);


    // Test if URL is reachable
    fetch(url, { method: 'HEAD' })
      .then(response => {

        if (response.ok) { // NOSONAR

        } else { // NOSONAR

        }
      })
      .catch(error => {
        console.error('URL test failed:', error);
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
      ...this.merchants.map(mrt => ({ id: mrt.mid, itemName: mrt.name }))
    ];
  }

  get acquirerOptions() {
    return [
      { id: '', itemName: 'All Acquirers' },
      ...this.acquirers.map(acq => ({ id: acq.code, itemName: acq.name }))
    ];
  }

  get formatOptions() {
    return [
      { id: 'csv', itemName: 'CSV' },
      { id: 'pdf', itemName: 'PDF' }
    ];
  }

  // Initialize VMS Filters after data is loaded
  initializeFilters(): void {
    this.filterList = [

      {
        label: 'Status',
        key: 'status',
        // icon: 'status.png',
        config: {
          type: 'select',
          get: 'itemName',
          enableSearch: true,
          isMulti: false
        },
        data: [
          { id: 0, itemName: 'All Statuses' },
          ...this.statuscodes.map((sts, index) => ({
            id: index + 1,
            itemName: sts.desc
          }))
        ]
      },
      {
        label: 'Merchant',
        key: 'merchant',
        // icon: 'merchant.png',
        config: {
          type: 'select',
          get: 'itemName',
          enableSearch: true,
          isMulti: false
        },
        data: [
          { id: 0, itemName: 'All Merchants' },
          ...this.merchants.map((mrt, index) => ({
            id: index + 1,
            itemName: mrt.name
          }))
        ]
      },
      {
        label: 'Acquirer',
        key: 'acquirer',
        // icon: 'acquirer.png',
        config: {
          type: 'select',
          get: 'itemName',
          enableSearch: true,
          isMulti: false
        },
        data: [
          { id: 0, itemName: 'All Acquirers' },
          ...this.acquirers.map((acq, index) => ({
            id: index + 1,
            itemName: acq.name
          }))
        ]
      },
      {
        label: 'Download Format',
        key: 'fileName',
        // icon: 'format.png',
        config: {
          type: 'select',
          get: 'itemName',
          enableSearch: false,
          isMulti: false
        },
        data: [
          { id: 1, itemName: 'CSV' },
          { id: 2, itemName: 'PDF' }
        ]
      },
      {
        label: 'Date Range',
        key: 'date',
        // icon: 'calendar.png',
        config: { type: 'date' },
        data: []
      },
    ];
    this.cdr.detectChanges();
  }

  // Handle filter changes from VMS filters - matching old code behavior
  onVmsFilterChange(filterValues: Record<string, unknown>): void {
    this.handleDateFilter(filterValues['date']);
    this.handleStatusFilter(filterValues['status']);
    this.handleMerchantFilter(filterValues['merchant']);
    this.handleAcquirerFilter(filterValues['acquirer']);
    this.handleFileNameFilter(filterValues['fileName']);

    this.cdr.detectChanges();
    this.generateReport();
  }

  private handleDateFilter(dateFilter: unknown): void {
    if (!dateFilter || typeof dateFilter !== 'object') {
      return;
    }

    const dateObj = dateFilter as { start?: string; end?: string };

    if (dateObj.start) {
      this.startDate = dateObj.start;
      const startDateObj = this.parseDate(dateObj.start);
      this.search_filter.from_date = this.datePipe.transform(startDateObj, 'yyyy-MM-dd');
    }

    if (dateObj.end) {
      this.endDate = dateObj.end;
      const endDateObj = this.parseDate(dateObj.end);
      this.search_filter.to_date = this.datePipe.transform(endDateObj, 'yyyy-MM-dd');
    }

    this.validateAndAlertDateRange();
  }

  private validateAndAlertDateRange(): void {
    const isValidStartDate = this.startDate && this.startDate !== 'Invalid Date';
    const isValidEndDate = this.endDate && this.endDate !== 'Invalid Date';

    if (isValidStartDate && isValidEndDate) {
      const startDateForValidation = this.parseDate(this.startDate);
      const endDateForValidation = this.parseDate(this.endDate);
      const dateDiff = this.getMonthDifference(startDateForValidation, endDateForValidation);

      if (!dateDiff.status) {
        alert(dateDiff.msg);
      }
    }
  }

  private handleStatusFilter(statusFilter: unknown): void {
    if (statusFilter === undefined || statusFilter === null) {
      return;
    }

    this.search_filter.status = this.extractFilterValue(
      statusFilter,
      this.statuscodes,
      'abbreviation'
    );
  }

  private handleMerchantFilter(merchantFilter: unknown): void {
    if (merchantFilter === undefined || merchantFilter === null) {
      return;
    }

    this.search_filter.merchant = this.extractFilterValue(
      merchantFilter,
      this.merchants,
      '_id',
      'mid'
    );
  }

  private handleAcquirerFilter(acquirerFilter: unknown): void {
    if (acquirerFilter === undefined || acquirerFilter === null) {
      return;
    }

    this.search_filter.acquirer = this.extractFilterValue(
      acquirerFilter,
      this.acquirers,
      'code'
    );
  }

  private handleFileNameFilter(fileNameFilter: unknown): void {
    if (fileNameFilter === undefined || fileNameFilter === null) {
      return;
    }

    this.search_filter.fileName = this.determineFileFormat(fileNameFilter);
  }

  private extractFilterValue(
    filterValue: unknown,
    dataArray: Record<string, string>[],
    primaryKey: string,
    fallbackKey?: string
  ): string {
    if (this.isObjectWithId(filterValue)) {
      return this.getValueFromObjectFilter(filterValue, dataArray, primaryKey);
    }

    if (this.isNonEmptyArray(filterValue)) {
      return this.getValueFromArrayFilter(filterValue, dataArray, fallbackKey ?? primaryKey);
    }

    return '';
  }

  private isObjectWithId(value: unknown): value is { id: number } {
    return typeof value === 'object' && value !== null && 'id' in value;
  }

  private isNonEmptyArray(value: unknown): value is number[] {
    return Array.isArray(value) && value.length > 0;
  }

  private getValueFromObjectFilter(
    filterValue: { id: number },
    dataArray: Record<string, string>[],
    key: string
  ): string {
    if (filterValue.id === 0) {
      return '';
    }

    const selectedItem = dataArray[filterValue.id - 1];
    return selectedItem?.[key] ?? '';
  }

  private getValueFromArrayFilter(
    filterValue: number[],
    dataArray: Record<string, string>[],
    key: string
  ): string {
    const selectedItem = dataArray.find((_, index) => index + 1 === filterValue[0]);
    return selectedItem?.[key] ?? '';
  }

  private determineFileFormat(fileNameFilter: unknown): string {
    if (this.isObjectWithId(fileNameFilter)) {
      return fileNameFilter.id === 1 ? 'csv' : 'pdf';
    }

    if (this.isNonEmptyArray(fileNameFilter)) {
      return fileNameFilter[0] === 1 ? 'csv' : 'pdf';
    }

    if (fileNameFilter === 1) {
      return 'csv';
    }

    if (fileNameFilter === 2) {
      return 'pdf';
    }

    return 'csv';
  }
}
