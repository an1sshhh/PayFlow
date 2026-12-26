import {
  Component,
  OnInit,
  OnDestroy,
  ElementRef,
  ChangeDetectorRef,
  input
} from '@angular/core';

import { ReactiveFormsModule, FormsModule } from '@angular/forms';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

// VMS Components
import { VmsModalComponent } from '../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsTableComponent, TableColumn, ActionOption, TableRow } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { CommonEditComponent, EntityConfig } from '../../../shared/components/common-edit/common-edit.component';
import { PaymentMethodConfigService } from '../../../shared/services/payment-method-config.service';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';
import { Subject, takeUntil, Subscription } from 'rxjs';

@Component({
  selector: 'app-bin-numbers',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    FormsModule,
    VmsModalComponent,
    VmsButtonComponent,
    VmsTableComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsPaginationComponent,
    CommonEditComponent,
    VmsToastComponent
],
  templateUrl: './bin-numbers.component.html',
  styleUrl: './bin-numbers.component.scss'
})
export class BinNumbersComponent implements OnInit, OnDestroy {
  readonly isEdit = input<string>('');

  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  access: any[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  // VMS Pagination properties - following credit-card pattern
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Legacy paginator for compatibility
  paginator = {
    page: 0,
    pageSize: 10,
    total: 100
  };

  items: any[] = [];
  banks: any[] = [];
  cards: any[] = [];
  countries: any[] = [];
  isLoading = true;
  activeTabId = 1;
  filtermodel: any;
  bankmodel: any;
  cardmodel: any;
  filters = {
    code: "",
    name: "",
    status: "" as any // Allow string or VmsSelect object
  };
  readonly bin_mapping_file : string = "../../../../assets/sample/bin_mapping_file.csv";
  initdone = false;
  fileToUpload: File | null = null;
  required: any;
  check: boolean = true;
  isEditModalOpen = false;

  // Common edit modal properties
  selectedBinId = '';
  selectedBinData: any = null;
  editConfig!: EntityConfig;

  API_URL = environment.apiUrl;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // VMS Table properties
  tableColumns: TableColumn[] = [
    { key: 'country', label: 'COUNTRY', type: 'text' },
    { key: 'bin_from', label: 'BIN FROM', type: 'text' },
    { key: 'bin_to', label: 'BIN TO', type: 'text' },
    { key: 'bank', label: 'BANK', type: 'text' },
    { key: 'type', label: 'TYPE', type: 'text' },
    {
      key: 'status', label: 'STATUS', type: 'badge', badgeMapping: {
        colors: {
          'true': 'success',
          'false': 'danger',
          'Active': 'success',
          'Inactive': 'danger'
        }
      }
    }
  ];

  tableOptions: ActionOption[] = [
    {
      label: 'Edit',
      binding: ['_id'],
      icon: 'edit'
    },
    {
      label: 'Delete',
      binding: ['_id'],
      icon: 'delete'
    }
  ];

  tableData: TableRow[] = [];

  private readonly subscriptions: Subscription[] = [];

  constructor(
    private readonly el: ElementRef,
    private readonly apiService: ApiService,
    private readonly cd: ChangeDetectorRef,
    private readonly configService: PaymentMethodConfigService,
    private readonly simpleAccessService: SimpleAccessService
  ) {
    this.initializeModels();
  }

  private async loadCountriesAndInitializeConfig(): Promise<void> {
    try {
      // Wait for countries to load, then initialize the config
      await this.getAllCountries();
      this.editConfig = this.configService.getBinNumbersConfig();
      // Ensure the countries field in the config is updated with the loaded countries
      this.updateCountriesInConfig();
    } catch (error) {
      console.error('Error loading countries:', error);
      // Fallback: initialize config anyway with empty/fallback countries
      this.editConfig = this.configService.getBinNumbersConfig();
    }
  }

  private updateCountriesInConfig(): void {
    // Find the country field and update its options with the loaded countries
    const countryField = this.editConfig.fields.find(field => field.key === 'country');
    if (countryField?.options) {
      countryField.options = [...this.countries];
    }
  }

  private initializeModels(): void {
    this.filtermodel = {
      "model": "binsmapping",
      "filters": {},
      "sortby": "code",
      "page": 0,
      "pagesize": 10,
      "sortdirection": -1,
      "fields": ["country", "bank", "type", "bin_from", "bin_to", "status"]
    };

    this.bankmodel = {
      "model": "banks",
      "filters": {},
      "sortby": "code",
      "page": 0,
      "pagesize": 1000,
      "sortdirection": -1,
      "fields": ["code", "name", "image", "status"]
    };

    this.cardmodel = {
      "model": "cards",
      "filters": {},
      "sortby": "code",
      "page": 0,
      "pagesize": 1000,
      "sortdirection": -1,
      "fields": ["code", "name", "image", "status"]
    };
  }

  ngOnInit(): void {
    this.loadCountriesAndInitializeConfig();
    this.initializeAccessControl();
    this.filterdata();
    this.bankdata();
    this.carddata();
    this.updateEditConfigOptions();
  }

  /**
   * Update edit configuration with dynamic options for banks and cards
   */
  private updateEditConfigOptions(): void {
    // Wait for banks and cards data to load, then update config
    setTimeout(() => {
      const bankField = this.editConfig.fields.find(f => f.key === 'bank');
      const typeField = this.editConfig.fields.find(f => f.key === 'type');

      if (bankField) {
        bankField.options = this.getBankOptions();
      }

      if (typeField) {
        typeField.options = this.getCardOptions();
      }
    }, 1000); // Give time for API calls to complete
  }

  /**
   * Initialize access control permissions for the bin numbers component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Payment Methods").pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access) {
        this.access = data.access;

        // Update access control flags based on access array
        this.canView = this.access.includes('View') || this.access.includes('read') || this.access.includes('write');
        this.canEdit = this.access.includes('Edit') || this.access.includes('write');
        this.canCreate = this.access.includes('create') || this.access.includes('add') || this.access.includes('write') || this.access.includes('Edit');
        this.canDelete = this.access.includes('delete') || this.access.includes('remove') || this.access.includes('write');


      } else {
        // Set all access to false if no data
        this.canView = false;
        this.canEdit = false;
        this.canCreate = false;
        this.canDelete = false;
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    this.subscriptions.forEach(sub => sub.unsubscribe());
  }

  getAllCountries(): Promise<void> {
    return new Promise((resolve, reject) => {
      // Try to get countries from service first
      this.configService.getCountriesAsync()
        .pipe(takeUntil(this.destroy$))
        .subscribe({
          next: (countries) => {
            if (countries && countries.length > 0) {
              this.countries = countries;
              resolve();
            } else {
              // Fallback to hardcoded countries if service doesn't have them yet
              this.countries = [
                { id: 'US', itemName: 'United States' },
                { id: 'IN', itemName: 'India' },
                { id: 'UK', itemName: 'United Kingdom' },
                { id: 'CA', itemName: 'Canada' }
              ];
              resolve();
            }
          },
          error: (error) => {
            console.error('Error loading countries from service:', error);
            // Fallback to hardcoded countries
            this.countries = [
              { id: 'US', itemName: 'United States' },
              { id: 'IN', itemName: 'India' },
              { id: 'UK', itemName: 'United Kingdom' },
              { id: 'CA', itemName: 'Canada' }
            ];
            resolve(); // Don't reject, use fallback
          }
        });
    });
  }

  filterdata(): void {
    this.isLoading = true;
    this.filtermodel.filters = {};

    // Set pagination parameters - convert 1-based currentPage to 0-based page
    this.filtermodel.page = this.currentPage - 1;
    this.filtermodel.pagesize = this.paginator.pageSize;

    if (this.filters.code !== "") {
      this.filtermodel.filters["code"] = "/" + this.filters.code + "/";
    }
    if (this.filters.name !== "") {
      this.filtermodel.filters["name"] = "/" + this.filters.name + "/";
    }

    // Status filter: handle VmsSelect object format {id: 'true', itemName: 'Active'}
    if (this.filters.status && this.filters.status !== "" && this.filters.status !== null) {
      // Check if it's an object with id property (VmsSelect format)
      if (typeof this.filters.status === 'object' && this.filters.status.id !== undefined) {
        // If "All" is selected (empty id), don't add status filter - show all records
        if (this.filters.status.id !== '') {
          this.filtermodel.filters["status"] = this.filters.status.id === "true";
        }
        // If id is empty ("All" option), don't add any status filter
      } else {
        // Handle string format (fallback)
        if (this.filters.status !== '') { // NOSONAR
          this.filtermodel.filters["status"] = this.filters.status === "true";
        }
      }
    }
    // Note: No default status filter since we're using hard deletes - show all existing records


    this.apiService.post(this.API_URL + '/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {

        // Handle different response structures
        const responseData = res.data || res;
        const rawItems = responseData.items || res["items"] || [];

        this.items = rawItems;

        // Transform data for VMS Table
        this.tableData = rawItems.map((item: any) => ({
          id: item._id || item.id,
          _id: item._id,
          country: this.getCountryName(item.country),
          bin_from: item.bin_from,
          bin_to: item.bin_to,
          bank: this.getBankName(item.bank),
          type: this.getCardName(item.type),
          status: item.status === true || item.status === 'true' ? 'Active' : 'Inactive'
        }));

        // Set VMS pagination properties
        this.totalRecords = res.pagination?.totalItems || responseData.total || res["total"] || 0;
        this.totalPages = Math.ceil(this.totalRecords / this.paginator.pageSize);

        // Keep legacy paginator for compatibility
        this.paginator.total = responseData.total || res["total"] || 0;
        this.paginator.page = this.filtermodel.page;


        this.initdone = true;
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: (error: any) => {
        console.error('Error fetching bin numbers data:', error);
        this.isLoading = false;
        this.initdone = true;
        this.cd.detectChanges();
      }
    });
  }

  bankdata(): void {
    this.bankmodel.filters = {};
    this.apiService.post(this.API_URL + '/base/filter', this.bankmodel).subscribe({
      next: (res: any) => {
        this.banks = res["items"] || [];
        this.updateEditConfigOptions(); // Update config after banks are loaded
        this.cd.detectChanges();
      },
      error: (error: any) => {
        console.error('Error fetching banks data:', error);
      }
    });
  }

  carddata(): void {
    this.cardmodel.filters = {};
    this.apiService.post(this.API_URL + '/base/filter', this.cardmodel).subscribe({
      next: (res: any) => {
        this.cards = res["items"] || [];
        this.updateEditConfigOptions(); // Update config after cards are loaded
        this.cd.detectChanges();
      },
      error: (error: any) => {
        console.error('Error fetching cards data:', error);
      }
    });
  }

  setActiveTab(tabId: number): void {
    this.activeTabId = tabId;
  }

  getActiveTabCSSClass(tabId: number): string {
    if (tabId !== this.activeTabId) {
      return '';
    }
    return 'active';
  }

  sort(event: any): void {
    this.filtermodel.sortby = event;
    this.filterdata();
  }

  // VMS Pagination handler - following correct pattern
  onPageChange(event: { page: number; pageSize: number } | number): void {

    // VMS pagination sends { page: number, pageSize: number } where page is 1-based
    if (event && typeof event === 'object' && 'page' in event) {
      this.currentPage = event.page; // Keep 1-based for display
      if (event.pageSize) {
        this.paginator.pageSize = event.pageSize;
      }
    } else if (typeof event === 'number') {
      this.currentPage = event; // Direct page number
    }

    this.filterdata();
  }

  // Legacy pagination for compatibility
  paginate(event: any): void {
    if (this.initdone === true) {
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.filterdata();
    }
  }

  add_new(): void {
    // Check create access before allowing new bin mapping creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new bin mappings. Please contact your administrator for access.');
      return;
    }

    // Option 1: Use modal for adding new records (restored functionality)
    this.selectedBinId = '';
    this.selectedBinData = {
      country: '',
      bin_from: '',
      bin_to: '',
      bank: '',
      type: '',
      status: true // Default to active status
    };
    this.isEditModalOpen = true;
  }

  // Method for inline editing - add new row directly
  addNewInline(): void {
    // Check create access before allowing new bin mapping creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new bin mappings. Please contact your administrator for access.');
      return;
    }
    // Add new empty row to items array for inline editing
    this.items.splice(0, 0, {
      country: "",
      bin_from: "",
      bin_to: "",
      bank: "",
      type: "",
      status: true
    });
  }

  save(index: number): void {
    this.required = {
      bin_from: this.items[index].bin_from,
      bin_to: this.items[index].bin_to,
      type: this.items[index].type
    };

    this.check = this.validation(this.required);
    if (this.check) {
      const rule = this.items[index];
      this.isLoading = true;

      // Use the same API structure as the old working implementation
      const sbCreate = this.apiService.post(this.API_URL + '/base/create', {
        model: 'binsmapping',
        data: rule
      }).subscribe({
        next: (res: any) => {
          this.items[index] = res;
          this.isLoading = false;
          if (res.status === false) {
            this.showErrorToast('Failed to save the record');
          } else {
            this.showSuccessToast('Record saved successfully');
          }
          this.cd.detectChanges();
        },
        error: (error: any) => {
          console.error('Error saving record:', error);
          this.showErrorToast('Error saving record');
          this.isLoading = false;
          this.cd.detectChanges();
        }
      });

      this.subscriptions.push(sbCreate);
    }
  }

  validation(required: any): boolean {
    // Basic validation logic
    return required.bin_from && required.bin_to && required.type;
  }

  handleFileInput(file: any): void {
    let reader: FileReader = new FileReader();
    let target: DataTransfer = <DataTransfer>file.target;

    if (target.files.length !== 1) {
      console.error("Cannot use multiple files");
      return;
    }

    reader.onload = () => {
      let binData = reader.result;
      let binRecordsArray = (<string>binData).split(/\r\n|\n/);
      let headersRowArray = binRecordsArray[0].split(",");

      if (headersRowArray[0] === "country" &&
        headersRowArray[1] === "bin number" &&
        headersRowArray[2] === "bank" &&
        headersRowArray[3] === "type" &&
        headersRowArray[4] === "status") {

        this.fileToUpload = file.target.files[0];
        if (this.fileToUpload) {
          let formData: FormData = new FormData();
          formData.append('file', this.fileToUpload);

          this.apiService.post(this.API_URL + '/bins/upload', formData).subscribe({
            next: (res: any) => {
              this.items = res;
            },
            error: (error: any) => {
              console.error('Error uploading file:', error);
            }
          });
        }
      } else {
        console.error("File headers are incorrect! Please check the sample file for sample file headers.");
      }
    };
    reader.readAsText(target.files[0]);
  }

  edit(id: string): void {
    // Check edit access before allowing bin mapping editing
    if (!this.canEdit) {
      this.showErrorToast('You do not have permission to edit bin mappings. Please contact your administrator for access.');
      return;
    }
    this.selectedBinId = id;
    // Find the bin data for editing
    this.selectedBinData = this.items.find(item => (item._id || item.id) === id);
    this.isEditModalOpen = true;
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedBinId = '';
    this.selectedBinData = null;
  }

  onBinUpdated(response?: any): void {
    if (response?.status) {
      this.showSuccessToast(response.message || 'Bin number mapping updated successfully');
    } else if (response) {
      this.showErrorToast(response.message || 'Failed to update bin number mapping');
    }

    this.filterdata();
    this.onEditModalClose();
  }

  onActionClicked(event: any): void {
    if (event.option.label === 'Edit') {
      this.edit(event.row._id || event.row.id);
    } else if (event.option.label === 'Delete') {
      this.deleteBin(event.row._id || event.row.id);
    }
  }

  deleteBin(id: string): void {
    // Check delete access before allowing bin mapping deletion
    if (!this.canDelete) {
      this.showErrorToast('You do not have permission to delete bin mappings. Please contact your administrator for access.');
      return;
    }

    if (confirm('Are you sure you want to delete this bin mapping?')) {


      // Use the new delete endpoint
      this.apiService.post(this.API_URL + '/base/delete', {
        model: 'binsmapping',
        id: id
      }).subscribe({
        next: (res: any) => {
          // Check for successful response
          if (res?.status === true) {
            this.showSuccessToast(res.message || 'Bin mapping deleted successfully');
            this.filterdata(); // Refresh the data
          } else {
            this.showErrorToast(res.message || 'Failed to delete the bin mapping');
          }
        },
        error: (error: any) => {
          console.error('Error deleting bin mapping:', error);
          this.showErrorToast('Error deleting bin mapping');
        }
      });
    }
  }

  // Math object for template
  Math = Math;

  // Getter methods for select options
  getBankOptions(): any[] {
    return this.banks.map(bank => ({ id: bank.code, itemName: bank.name }));
  }

  getCardOptions(): any[] {
    return this.cards.map(card => ({ id: card.code, itemName: card.name }));
  }

  // Helper methods for table display
  getCountryName(countryCode: string): string {
    const country = this.countries.find(c => c.id === countryCode);
    return country ? country.itemName : countryCode || '';
  }

  getBankName(bankCode: string): string {
    const bank = this.banks.find(b => b.code === bankCode);
    return bank ? bank.name : bankCode || '';
  }

  getCardName(cardCode: string): string {
    const card = this.cards.find(c => c.code === cardCode);
    return card ? card.name : cardCode || '';
  }

  // VMS Table event handlers
  onTableAction(event: { option: ActionOption; row: TableRow }): void {
    const { option, row } = event;

    switch (option.label) {
      case 'Edit':
        this.editBinMapping(row['_id']);
        break;
      case 'Delete':
        this.deleteBinMapping(row['_id']);
        break;
    }
  }

  private editBinMapping(id: string): void {
    // Find the original item data
    const itemData = this.items.find(item => item._id === id);
    if (itemData) {
      this.selectedBinId = id;
      // Convert data for proper binding in the modal
      this.selectedBinData = {
        ...itemData,
        // Ensure status is properly converted for select binding
        status: itemData.status === true || itemData.status === 'true' || itemData.status === 'Active'
      };
      this.isEditModalOpen = true;
    }
  }

  private deleteBinMapping(id: string): void {
    // Check delete access before allowing bin mapping deletion
    // if (!this.canDelete) {
    //   this.showErrorToast('You do not have permission to delete bin mappings. Please contact your administrator for access.');
    //   return;
    // }

    if (confirm('Are you sure you want to delete this BIN mapping?')) {


      // Use the new delete endpoint
      this.apiService.post(this.API_URL + '/base/delete', {
        model: 'binsmapping',
        id: id
      }).subscribe({
        next: (res: any) => {
          // Check for successful response
          if (res?.status === true) {
            this.showSuccessToast(res.message || 'BIN mapping deleted successfully');
            this.filterdata(); // Refresh the data
          } else {
            this.showErrorToast(res.message || 'Failed to delete the BIN mapping');
          }
        },
        error: (error: any) => {
          console.error('Error deleting BIN mapping:', error);
          this.showErrorToast('Failed to delete BIN mapping');
        }
      });
    }
  }

  reset_filters(): void {
    this.filters.status = "";
    this.filters.code = "";
    this.filters.name = "";

    // Reset pagination to first page
    this.currentPage = 1;
    this.totalRecords = 0;
    this.totalPages = 0;

    this.filterdata();
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'success';
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'error';
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }

  downloadSampleFile(): void {
    // Create a temporary link element and trigger download
    const link = document.createElement('a');
    link.href = this.bin_mapping_file;
    link.download = 'bin_mapping_sample.csv';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }
}


