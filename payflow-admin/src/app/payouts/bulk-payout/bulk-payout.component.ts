import { Component, inject, OnInit, ChangeDetectorRef } from "@angular/core";

import { FormsModule } from "@angular/forms";

import { ApiService } from "../../shared/services/api.service";
import { environment } from "../../../environments/environment";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";
import { VmsSelectComponent } from "../../shared/components/forms-components/vms-select/vms-select.component";
import {
  ActionOption,
  TableColumn,
  VmsTableComponent,
} from "../../shared/components/data-components/vms-table/vms-table.component";
import {
  FilterList,
  VmsFiltersComponent,
} from "../../shared/components/navigation-components/vms-filters/vms-filters.component";
import { VmsPaginationComponent } from "../../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";
import { VmsSpinnerComponent } from "../../shared/components/ui-components/vms-spinner/vms-spinner.component";

interface BulkPayoutEntry {
  _id: string;
  id: string;
  merchant: string;
  merchant_id: string;
  status: string;
  amount: number;
  createdAt: string;
}

@Component({
  selector: 'app-bulk-payout',
  imports: [
    FormsModule,
    VmsButtonComponent,
    VmsSelectComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsPaginationComponent,
    VmsSpinnerComponent
],
  templateUrl: './bulk-payout.component.html',
  styleUrl: './bulk-payout.component.scss'
})
export class BulkPayoutComponent implements OnInit {
  filtermodel: {
    model: string;
    filters: Record<string, string | boolean | unknown>; // NOSONAR
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    search: string;
  } = {
      model: "bulk_payout",
      filters: {},
      sortby: "_id",
      page: 1,
      pagesize: 10,
      sortdirection: -1,
      search: "",
    };

  filters: {
    merchant: string;
  } = {
      merchant: "",
    };

  private readonly ApiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  API_URL = environment.apiUrl;

  bulkPayoutEntries: BulkPayoutEntry[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  fileinput = ""

  filename = ""
  file: File | null = null

  // Separate upload merchant selection
  selectedUploadMerchant: any = null
  selectedUploadMerchantId: string = ""

  // Merchant data
  merchantList: any[] = [];
  merchantOptions: { id: number; itemName: string }[] = [];

  columns: TableColumn[] = [
    { key: "name", label: "UPLOADED BY" },
    { key: "createdAt", label: "UPLOADED ON" },
    { key: "merchantName", label: "MERCHANT NAME" },
    { key: "original_filename", label: "Uploaded File Name " },
    { key: "channel", label: "PLATFORM" },
    {
      key: "status", label: "STATUS", type: "badge",
      badgeMapping: {
        colors: {
          PENDING: 'orange',
          PROCESSING: 'blue',
          COMPLETED: 'green',
          FAILED: 'red',
          PARTIALLY_FAILED: 'purple',
        }
      }
    },
  ];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);

  // Dynamic table options - only show download for completed/invalid files
  getTableOptions(row: any): ActionOption[] {
    if (row.status === 'COMPLETED' || row.status === 'INVALID FILE') {
      return [
        {
          label: "Download",
          binding: ["_id"],
          icon: "download",
        }
      ];
    }
    return []; // No actions for other statuses
  }

  tableOptions: ActionOption[] = [];

  filterList: FilterList[] = [];

  ngOnInit() {
    this.loadMerchantsList();
    this.filterdata();
  }

  // Download functionality like old code
  downloadLink(id: string): string {
    return `${this.API_URL}/base/bulk-payout/file/${id}`;
  }

  downloadSample(): string {
    return `${this.API_URL}/base/bulk-payout/sample-file`;
  }

  // Handle table action clicks
  onTableAction(event: any): void {
    if (event.option.label === 'Download') {
      this.downloadFile(event.row._id);
    }
  }

  // Download file method
  downloadFile(id: string): void {
    const downloadUrl = this.downloadLink(id);
    window.open(downloadUrl, '_blank');
  }

  // Download sample file method
  downloadSampleFile(): void {
    const sampleUrl = this.downloadSample();
    window.open(sampleUrl, '_blank');
  }

  loadMerchantsList(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    this.ApiService.get(`${this.API_URL}/merchant/merchant/getMerchantList`).subscribe({
      next: (response: any) => {
        if (response.status && response.data) {
          this.merchantList = response.data;
          this.merchantOptions = this.merchantList.map((merchant, index) => ({
            id: index + 1,
            itemName: merchant.name,
            originalId: merchant._id
          }));

          this.loadFilterOptions();
        }
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error('Error loading merchants:', error);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  loadFilterOptions(): void {
    this.filterList = [
      {
        label: "Merchant",
        key: "merchant",
        icon: "info_black.svg",
        config: {
          type: "select",
          get: "itemName",
          enableSearch: true,
          isMulti: false,
        },
        data: this.merchantOptions,
      },
    ];
  }

  filterdata() {
    this.isLoading = true;
    this.cdr.detectChanges();
    this.filtermodel.filters = {};

    if (this.filters.merchant) {
      this.filtermodel.filters['merchant'] = this.filters.merchant;
    }

    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        if (res.status && res.data && res.pagination) {
          const responseData = res.data.items || [];
          this.bulkPayoutEntries = responseData.map((item: any) => ({
            ...item,
            id: item._id,
            merchantName: item.merchant?.name || 'N/A',
            name: item.created_by?.full_name || 'N/A',
            createdAt: this.formatDate(item.createdAt),
            // Add status badge styling
            status: this.getStatusBadge(item.status)
          }));

          this.totalRecords = res.pagination.totalItems || 0;
          this.totalPages = res.pagination.totalPages || 0;
          this.currentPage = res.pagination.currentPage || 1;
        }

        this.simpleAccessService.getData("Payouts", "Bulk Payout").pipe(takeUntil(this.destroy$)).subscribe(data => {

          if (data?.access?.includes("Export")) {
            this.tableOptions = [
              {
                label: "Download",
                binding: ["_id"],
                icon: "download",
              }
            ]
          }
          this.cdr.detectChanges();
        });

        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (error) => {
        console.error("Filter Error:", error);
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  onPageChange(event: { page: number, pageSize: number }) {
    this.currentPage = event.page;
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.cdr.detectChanges();
    this.filterdata();
  }

  onResetFilters(): void {
    // Reset filter merchant
    this.filters = {
      merchant: "",
    };

    // Reset upload merchant selection
    this.selectedUploadMerchant = null;
    this.selectedUploadMerchantId = "";

    // Reset file upload
    this.filename = "";
    this.file = null;

    // Reset file input DOM element
    const fileInput = document.querySelector('.file-input') as HTMLInputElement;
    if (fileInput) {
      fileInput.value = '';
    }

    this.filtermodel.page = 1;
    this.cdr.detectChanges();
    this.filterdata();
  }

  onApplyFilter(event: {
    merchant?: { id: number; itemName: string };
    status?: { id: number; itemName: string };
  }) {
    this.filtermodel.page = 1;

    if (event.merchant) {
      const selectedMerchant = this.merchantOptions.find(opt => opt.id === event.merchant!.id);
      this.filters.merchant = selectedMerchant ? selectedMerchant.itemName : "";
    } else {
      this.filters.merchant = "";
    }

    this.cdr.detectChanges();
    this.filterdata();
  }

  formatDate(dateString: any): string {
    if (!dateString) return '';

    const date = new Date(dateString);

    if (isNaN(date.getTime())) return '';

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');

    return `${day}/${month}/${year} ${hours}:${minutes}`;
  }

  // Get status badge for display
  getStatusBadge(status: string): string {
    return status || 'N/A';
  }

  // Check if download is available for this row
  isDownloadAvailable(row: any): boolean {
    return row.status === 'COMPLETED' || row.status === 'INVALID FILE';
  }
  onFileInput(event: any) {
    const files = event.target.files
    const file = files[0]
    this.filename = file.name
    this.file = file
    this.cdr.detectChanges();
  }

  // Method to handle VMS button click for file upload
  onFileUploadClick() {
    const fileInput = document.querySelector('.file-input') as HTMLInputElement;
    if (fileInput) {
      fileInput.click();
    }
  }

  onSubmit() {
    // Validation with user feedback
    if (!this.file) {
      alert('Please select a file to upload');
      return;
    }

    if (!this.selectedUploadMerchant) {
      alert('Please select a merchant for upload');
      return;
    }

    // Use the pre-stored merchant ID from onUploadMerchantChange
    const merchantId = this.selectedUploadMerchantId;

    if (!merchantId) {
      alert('Could not find merchant ID. Please select a merchant again.');
      return;
    }

    const formData = new FormData();
    // Tokens are now in httpOnly cookies - no need to retrieve manually
    formData.append('file', this.file);
    formData.append('merchant', merchantId); // Send merchant ID (ObjectId)

    this.isLoading = true;
    this.cdr.detectChanges();

    // Tokens are now in httpOnly cookies - no need to set headers manually
    this.ApiService.post(`${this.API_URL}/base/payout`, formData).subscribe({
      next: (result: any) => {

        this.isLoading = false;

        if (result.status) {
          // Reset form state
          this.selectedUploadMerchant = null;
          this.selectedUploadMerchantId = "";
          this.filename = "";
          this.file = null;

          // Reset file input DOM element
          const fileInput = document.querySelector('.file-input') as HTMLInputElement;
          if (fileInput) {
            fileInput.value = '';
          }

          // Force change detection after reset
          this.cdr.detectChanges();

          // Show success message
          alert('Bulk payout file uploaded successfully!');

          // Refresh table to show new upload
          this.filterdata();
        } else {
          alert('Failed to upload bulk payout file: ' + (result.message || 'Unknown error'));
          this.cdr.detectChanges();
        }
      },
      error: (error) => {
        console.error('Bulk payout upload error:', error);
        this.isLoading = false;
        this.cdr.detectChanges();
        alert('Error uploading bulk payout file. Please try again.');
      }
    });
  }

  // Handler for upload merchant selection
  onUploadMerchantChange(selected: any) {
    if (selected) {
      // Store the full object to maintain VMS Select compatibility
      this.selectedUploadMerchant = selected;

      // Extract merchant ID for backend
      if (typeof selected === 'object' && selected.itemName) {
        const merchant = this.merchantList.find(m => m.name === selected.itemName);
        this.selectedUploadMerchantId = merchant ? (merchant._id || merchant.id) : '';
      } else if (typeof selected === 'string') {
        const merchant = this.merchantList.find(m => m.name === selected);
        this.selectedUploadMerchantId = merchant ? (merchant._id || merchant.id) : '';
      }

      this.cdr.detectChanges();
    }
  }
  donwloadSample() {
    return `${this.API_URL}/base/bulk-payout/sample-file`
  }
}