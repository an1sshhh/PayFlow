import { Component, inject, OnInit, ChangeDetectorRef, viewChild } from "@angular/core";
import { CommonModule } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { ApiService } from "../../shared/services/api.service";
import { environment } from "../../../environments/environment";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";
import { VmsInputComponent } from "../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsSelectOption } from "../../shared/components/forms-components/vms-select/vms-select.component";
import { VmsModalComponent } from "../../shared/components/layout-components/vms-modal/vms-modal.component";
import {
  VmsTableComponent,
  TableColumn,
  ActionOption,
} from "../../shared/components/data-components/vms-table/vms-table.component";
import {
  VmsFiltersComponent,
  FilterList,
} from "../../shared/components/navigation-components/vms-filters/vms-filters.component";
import { VmsSearchComponent } from "../../shared/components/navigation-components/vms-search/vms-search.component";
import { VmsPaginationComponent } from "../../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsTabsComponent } from "../../shared/components/layout-components/vms-tabs/vms-tabs.component";
import { VmsToastComponent } from "../../shared/components/notification-components/vms-toast/vms-toast.component";
import { Subject, takeUntil } from "rxjs";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";

interface BlocklistItem {
  _id: string;
  id: string;
  value: string;
  expiry?: string;
  created_at?: string;
}

interface BlocklistTab {
  id: number;
  name: string;
  model: string;
  label: string;
}

interface FilterModel {
  model: string;
  filters: Record<string, string | number | boolean>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
}

@Component({
  selector: "app-blocklists",
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsButtonComponent,
    VmsInputComponent,
    VmsModalComponent,
    VmsTableComponent,
    VmsFiltersComponent,
    VmsSearchComponent,
    VmsPaginationComponent,
    VmsTabsComponent,
    VmsToastComponent,
  ],
  templateUrl: "./blocklists.component.html",
  styleUrl: "./blocklists.component.scss",
})
export class BlocklistsComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  API_URL = environment.apiUrl;
  errorMessage = "";
  // Tab Management
  activeTabId = 1;
  private _activeTabIndex = 0;
  activeTabModel = "restrictemail";

  get activeTabIndex(): number {
    return this._activeTabIndex;
  }

  set activeTabIndex(value: number) {

    this._activeTabIndex = value;
    const tab = this.blocklistTabs[value];

    if (tab) {

      this.setActiveTab(tab.id, tab.model);
    } else {
      console.error(
        "Tab not found for index:",
        value,
        "Available tabs:",
        this.blocklistTabs
      );
    }
  }

  blocklistTabs: BlocklistTab[] = [
    { id: 1, name: "Emails", model: "restrictemail", label: "Email" },
    {
      id: 2,
      name: "Issuer Country",
      model: "restrictissuercountry",
      label: "Issuer Country",
    },
    {
      id: 3,
      name: "IP Address",
      model: "restrictipaddress",
      label: "IP Address",
    },
    { id: 4, name: "BINs", model: "restrictbinrange", label: "BIN" },
    { id: 5, name: "Card Number", model: "restrictcard", label: "Card Number" },
    {
      id: 6,
      name: "User Country",
      model: "restrictusercountry",
      label: "User Country",
    },
    {
      id: 7,
      name: "Mobile Numbers",
      model: "restrictmobilenumber",
      label: "Mobile Number",
    },
    { id: 8, name: "Domain", model: "restrictdomain", label: "Domain" },
    { id: 9, name: "UPI", model: "restrictupi", label: "UPI/VPA" },
  ];

  // Data Management
  blocklistItems: BlocklistItem[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  // Permissions
  hasEditAccess = false;

  // Modal Management
  showEditModal = false;
  modalId = 0; // Add counter to force re-render
  selectedItemId: string | undefined;
  editItem: BlocklistItem = {
    _id: "",
    id: "",
    value: "",
    expiry: "",
  };

  //toaster
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Search and Filters
  searchQuery = "";
  searchValue: { text: string; field: unknown } = { text: "", field: null };
  selectedBlocklistType = "";

  // Table Configuration
  get columns(): TableColumn[] {
    return [
      { key: "value", label: this.getActiveTabLabel() }, // Use exact same labels as old code
      { key: "expiry", label: "expires on" },
    ];
  }

  tableOptions: ActionOption[] = [
    {
      label: "Edit",
      icon: "edit",
    },
  ];

  filterList: FilterList[] = [];

  filtermodel: FilterModel = {
    model: "restrictemail",
    filters: {},
    sortby: "updatedAt",
    page: 1,
    pagesize: 10,
    sortdirection: -1,
    fields: ["value", "expiry"],
  };

  get activeTab(): BlocklistTab {
    return (
      this.blocklistTabs.find((tab) => tab.id === this.activeTabId) ||
      this.blocklistTabs[0]
    );
  }

  get blocklistTypeOptions(): VmsSelectOption[] {
    return this.blocklistTabs.map((tab) => ({
      id: tab.model,
      itemName: tab.name,
    }));
  }

  get vmsTabs(): { label: string; disabled?: boolean }[] {
    return this.blocklistTabs.map((tab) => ({
      label: tab.name,
      disabled: false,
    }));
  }

  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  readonly vmsFilters = viewChild(VmsFiltersComponent);
  editAccess = false;

  ngOnInit(): void {
    this.loadFilterOptions();
    this.checkRoleAccess();
    this.loadBlocklistData();
    this.simpleAccessService.getData("Automation", "Blocklists").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  trackByTabId(index: number, tab: BlocklistTab): number {
    return tab.id;
  }

  checkRoleAccess(): void {
    //  : Implement role access check based on your authentication service
    this.hasEditAccess = true; // For now, set to true
  }

  loadFilterOptions(): void {
    this.filterList = [
      {
        label: "Blocklist Type",
        key: "blocklistType",
        icon: "filter_list",
        config: {
          type: "select",
          get: "itemName",
          enableSearch: true,
          isMulti: false,
        },
        data: this.blocklistTypeOptions,
      },
    ];
  }

  setActiveTab(tabId: number, model: string): void {

    this.activeTabId = tabId;
    this._activeTabIndex = tabId - 1;
    this.activeTabModel = model;

    // Clear search when switching tabs
    this.searchQuery = "";
    this.searchValue = { text: "", field: null };

    // Reset pagination
    this.currentPage = 1;

    // Load data for the new tab
    this.loadBlocklistData();
  }

  loadBlocklistData(): void {

    this.isLoading = true;

    this.filtermodel = {
      model: this.activeTabModel,
      filters: {},
      sortby: "updatedAt",
      page: this.currentPage,
      pagesize: 10,
      sortdirection: -1,
      fields: ["value", "expiry"],
    };

    if (this.searchQuery) {
      this.filtermodel.filters["value"] = "/" + this.searchQuery + "/";
    }

    this.apiService
      .post<{ items?: BlocklistItem[]; total?: number }>(
        this.API_URL + "/base/filter",
        this.filtermodel
      )
      .subscribe({
        next: (response: any) => {
          if (response.data?.items) {
            this.blocklistItems = response.data.items.map((item: any) => {
              const originalValue = item.value;

              const maskedValue =
                this.activeTabModel === "restrictcard"
                  ? this.maskCardNumber(originalValue)
                  : originalValue;

              const processedItem = {
                ...item,
                id: item._id,
                value: maskedValue,
              };

              return processedItem;
            });

            const itemsCount = response.data.items.length;
            this.totalRecords = response.pagination?.totalItems || response.data?.total || itemsCount;
            this.totalPages = response.pagination?.totalPages || Math.ceil(this.totalRecords / this.filtermodel.pagesize) || 1;
            this.currentPage = response.pagination?.currentPage || this.currentPage;
          } else if (response.items) {
            this.blocklistItems = response.items.map((item: any) => {
              const originalValue = item.value;

              const maskedValue =
                this.activeTabModel === "restrictcard"
                  ? this.maskCardNumber(originalValue)
                  : originalValue;

              return {
                ...item,
                id: item._id,
                value: maskedValue,
              };
            });

            const itemsCount = response.items.length;
            this.totalRecords = response.total || itemsCount;
            this.totalPages = Math.ceil(this.totalRecords / this.filtermodel.pagesize) || 1;
          } else {
            this.blocklistItems = [];
            this.totalRecords = 0;
            this.totalPages = 0;
          }
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: (err) => {
          console.error("Error loading blocklist data:", err);
          this.blocklistItems = [];
          this.isLoading = false;
          this.cdr.detectChanges();
        },
      });
  }

  private maskCardNumber(cardNumber: string): string {
    // Exactly match old code MaskCharacter function
    if (!cardNumber) {
      return cardNumber;
    }
    return (
      cardNumber.substring(0, 3) +
      "*********" +
      cardNumber.substring(cardNumber.length - 3, cardNumber.length)
    );
  }

  onApplyFilter(event: { blocklistType?: VmsSelectOption }): void {
    if (event.blocklistType) {
      const selectedTab = this.blocklistTabs.find(
        (tab) => tab.model === event.blocklistType!.id
      );
      if (selectedTab) {
        this.setActiveTab(selectedTab.id, selectedTab.model);
      }
    }
  }

  onSearchChange(searchValue: { text: string; field: unknown }): void {
    this.searchQuery = searchValue.text;
    this.currentPage = 1;
    this.filtermodel.page = 1;
    this.loadBlocklistData();
  }

  onSearch(event: Event): void {
    this.searchQuery = (event.target as HTMLInputElement).value;
    this.currentPage = 1;
    this.filtermodel.page = 1;
    this.loadBlocklistData();
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.currentPage = event.page;
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.loadBlocklistData();
  }

  resetFilters(): void {
    this.searchQuery = "";
    this.searchValue = { text: "", field: null };
    this.selectedBlocklistType = "";

    // Reset the VMS Filters dropdown UI
    this.vmsFilters()?.resetFilters();

    this.setActiveTab(1, "restrictemail");
  }

  private clearModalData(): void {
    this.selectedItemId = undefined;
    this.editItem = {
      _id: "",
      id: "",
      value: "",
      expiry: "",
    };
    this.isMasked = true;
    this.unMaskedCardNumber = "";
    this.maskedCardNumber = "";
    this.errorMessage = "";
  }

  private openModalAfterDelay(): void {
    this.showEditModal = true;
    this.cdr.detectChanges();
  }

  // Modal Operations
  openCreateModal(): void {
    this.showEditModal = false;
    this.modalId++;
    this.clearModalData();
    this.cdr.detectChanges();
    this.showEditModal = true;
    this.cdr.detectChanges();
  }

  openEditModal(itemId: string): void {
    this.showEditModal = false;
    this.modalId++;
    this.selectedItemId = itemId;
    this.errorMessage = "";

    // For card numbers, always fetch from API to get original value like old code
    if (this.activeTabModel === "restrictcard") {
      this.loadItemForEdit(itemId);
    } else {
      // For non-card items, use the existing data directly
      const existingItem = this.blocklistItems.find(
        (item) => item.id === itemId || item._id === itemId
      );

      if (existingItem) {
        this.editItem = {
          ...existingItem,
          id: existingItem._id,
        };
        this.openModalAfterDelay();
      } else {
        // Fall back to API call if item not found in current data
        this.loadItemForEdit(itemId);
      }
    }
  }

  closeEditModal(): void {
    this.showEditModal = false;
    this.clearModalData();
    this.cdr.detectChanges();
  }

  private handleCardNumberMasking(cardValue: string): void {
    this.unMaskedCardNumber = cardValue;
    this.maskedCardNumber = this.maskCardNumber(cardValue);
    this.editItem.value = this.maskedCardNumber;
    this.isMasked = true;
  }

  loadItemForEdit(itemId: string): void {
    this.isLoading = true;
    this.errorMessage = "";

    const payload = {
      model: this.activeTabModel,
      id: itemId,
      fields: ["value", "expiry"]
    };

    this.apiService
      .post<BlocklistItem>(
        `${this.API_URL}/base/find/data/byid`,
        payload
      )
      .subscribe({
        next: (response) => {
          const itemData = response.data || response;

          if (itemData?._id) {
            this.editItem = {
              ...itemData,
              id: itemData._id,
            };

            if (this.activeTabModel === "restrictcard") {
              const cardValue = itemData.value || '****-****-****-****';
              this.handleCardNumberMasking(cardValue);
            }

            this.openModalAfterDelay();
          } else {
            console.warn('No item data found in response:', response);
            this.showErrorToast("Item not found or access denied.");
          }
          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: (err) => {
          console.error("Error loading item for edit:", err);
          this.isLoading = false;
          this.showErrorToast("Error loading item for edit. Please try again.");
        },
      });
  }

  private getValueToSend(): string {
    if (this.activeTabModel === "restrictcard" && this.unMaskedCardNumber) {
      return this.unMaskedCardNumber;
    }
    return this.editItem.value;
  }

  private handleSaveSuccess(action: "created" | "updated"): void {
    this.isLoading = false;
    this.closeEditModal();
    this.loadBlocklistData();

    setTimeout(() => {
      this.showSuccessToast(
        `${this.getActiveTabLabel()} ${action} successfully`
      );
    }, 100);
  }

  private handleSaveError(action: "create" | "update"): void {
    this.isLoading = false;
    this.showErrorToast(
      `Failed to ${action} ${this.getActiveTabLabel().toLowerCase()}`
    );
  }

  saveItem(): void {
    if (!this.editItem.value) {
      this.showErrorToast("Please enter a value");
      return;
    }

    this.isLoading = true;

    if (this.activeTabModel === "restrictemail" && !this.editItem.value.includes("@")) {
      this.isLoading = false;
      this.errorMessage = "Please enter a valid email address";
      return;
    }

    if (this.activeTabModel === "restrictdomain") {
      const domainError = this.validateDomain(this.editItem.value);
      if (domainError) {
        this.isLoading = false;
        this.errorMessage = domainError;
        return;
      }
    }

    const valueToSend = this.getValueToSend();

    if (this.selectedItemId) {
      const updatePayload: { value?: string; expiry: any } = {
        value: valueToSend,
        expiry: this.editItem.expiry,
      };
      // The server only ever returns a masked card number (PCI DSS 3.4). If the
      // user didn't type a new number, leave the stored one untouched.
      if (this.activeTabModel === "restrictcard" && valueToSend?.includes("*")) {
        delete updatePayload.value;
      }

      this.apiService
        .put(
          `${this.API_URL}/base/update/${this.activeTabModel}/${this.selectedItemId}`,
          updatePayload
        )
        .subscribe({
          next: () => this.handleSaveSuccess("updated"),
          error: (err) => {
            console.error("Error updating item:", err);
            this.handleSaveError("update");
          },
        });
    } else {
      const createPayload = {
        model: this.activeTabModel,
        data: {
          value: valueToSend,
          expiry: this.editItem.expiry,
        },
      };

      this.apiService
        .post(`${this.API_URL}/base/create`, createPayload)
        .subscribe({
          next: (res:any) => {
            if( res && res.status === false){
               this.showErrorToast(res.message);
               this.isLoading = false;
               return;
            }
            this.isLoading = false;
            this.closeEditModal();
            this.loadBlocklistData();
            
            setTimeout(() => {
              this.showSuccessToast(
                `${this.getActiveTabLabel()} created successfully`
              );
            }, 100);
          },
          error: (err) => {
            console.error("Error creating item:", err);
            this.handleSaveError("create");
          },
        });
    }
  }

  onTableAction(event: { option: ActionOption; row: BlocklistItem }): void {
    const action = event.option.label.toLowerCase();
    switch (action) {
      case "edit":
        this.openEditModal(event.row.id);
        break;
      case "delete":
        this.deleteItem(event.row.id);
        break;
    }
  }

  deleteItem(itemId: string): void {
    if (confirm("Are you sure you want to delete this item?")) {
      // For DELETE requests, we'll use query parameter approach since Angular HTTP delete doesn't support body well
      this.apiService
        .delete(
          `${this.API_URL}/base/delete/${itemId}?model=${this.activeTabModel}`
        )
        .subscribe({
          next: () => {
            this.showSuccessToast(
              `${this.getActiveTabLabel()} deleted successfully`
            );
            this.loadBlocklistData();
            this.cdr.detectChanges();
          },
          error: (err) => {
            console.error("Error deleting item:", err);
            this.showErrorToast(
              `Failed to delete ${this.getActiveTabLabel().toLowerCase()}`
            );
            this.cdr.detectChanges();
          },
        });
    }
  }

  // Card number mask toggle functionality - matching old component
  isMasked = true;
  unMaskedCardNumber = "";
  maskedCardNumber = "";

  private readonly modelToLabelMap: Record<string, string> = {
    'restrictbinrange': 'BIN',
    'restrictissuercountry': 'Issuer Country',
    'restrictipaddress': 'Ip Address',
    'restrictcard': 'Card Number',
    'restrictusercountry': 'User Country',
    'restrictmobilenumber': 'Mobile Numbers',
    'restrictdomain': 'Domain',
    'restrictupi': 'UPI/VPA',
    'restrictemail': 'Email'
  };

  getActiveTabLabel(): string {
    return this.dropdownvalue(this.activeTabModel);
  }

  dropdownvalue(modelname: string): string {
    return this.modelToLabelMap[modelname] || modelname;
  }

  toggleMask(): void {
    this.isMasked = !this.isMasked;
    if (this.editItem && this.activeTabModel === "restrictcard") {
      this.editItem.value = this.isMasked
        ? this.maskedCardNumber
        : this.unMaskedCardNumber;
    }
  }

  onValueChange(newValue: string): void {
    this.editItem.value = newValue;

    // If this is a card number field and user is editing, update the appropriate value
    if (this.activeTabModel === "restrictcard") {
      if (this.isMasked) {
        // If currently masked and user edits, it's probably the masked value
        this.maskedCardNumber = newValue;
      } else {
        // If currently unmasked and user edits, it's the unmasked value
        this.unMaskedCardNumber = newValue;
      }
    }
  }

  private showToast_helper(message: string, type: "success" | "error" | "warning" | "info"): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showSuccessToast(message: string): void {
    this.showToast_helper(message, "success");
  }

  private showErrorToast(message: string): void {
    this.showToast_helper(message, "error");
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }


  private validateEmail(value: string): boolean {
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/; // NOSONAR
    return emailPattern.test(value);
  }

  private validateCardNumber(value: string): boolean {
    const numericPattern = /^[0-9]+$/; // NOSONAR
    return numericPattern.test(value);
  }

  private validateMobileNumber(value: string): boolean {
    return /^[0-9]{10}$/.test(value); // NOSONAR
  }

  /** Maximum allowed length for a domain/URL blocklist value. */
  private static readonly DOMAIN_MAX_LENGTH = 250;

  /**
   * Validate a domain blocklist value.
   * Accepts a bare domain (e.g. "example.com", "sub.example.co.uk") or a full URL
   * (e.g. "https://example.com/path"). Rejects broken/malformed URLs, values with
   * spaces, and values longer than {@link DOMAIN_MAX_LENGTH} characters.
   *
   * @returns An empty string when valid, otherwise a human-readable error message.
   */
  private validateDomain(value: string): string {
    const trimmed = value.trim();

    if (!trimmed) {
      return "Please enter a domain";
    }

    if (trimmed.length > BlocklistsComponent.DOMAIN_MAX_LENGTH) {
      return `Domain must be ${BlocklistsComponent.DOMAIN_MAX_LENGTH} characters or fewer`;
    }

    if (/\s/.test(trimmed)) {
      return "Domain must not contain spaces";
    }

    // Strip an optional scheme and path so we can validate just the hostname.
    let host = trimmed;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) {
      // Full URL — parse it and pull out the hostname.
      try {
        host = new URL(trimmed).hostname;
      } catch {
        return "Please enter a valid domain or URL";
      }
    } else {
      // Bare domain, possibly with a path/query — keep only the host portion.
      host = host.split("/")[0].split("?")[0];
    }

    if (!host) {
      return "Please enter a valid domain or URL";
    }

    // Validate the hostname: labels of letters/digits/hyphens separated by dots,
    // no leading/trailing hyphen per label, and a TLD of at least two letters.
    const domainPattern =
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i; // NOSONAR
    if (!domainPattern.test(host)) {
      return "Please enter a valid domain (e.g. example.com)";
    }

    return "";
  }

  private hasNonNumericChars(value: string): boolean {
    return /[^0-9]/.test(value); // NOSONAR
  }

  validateInput(): void {
    const value = this.editItem.value?.trim() || "";

    if (this.activeTabModel === "restrictemail") {
      this.errorMessage = this.validateEmail(value) ? "" : "Please enter a valid email address";
    } else if (this.activeTabModel === "restrictcard") {
      // An unchanged, server-masked number is fine: it won't be sent on save.
      const unchangedMasked = !!this.selectedItemId && value.includes("*");
      this.errorMessage = unchangedMasked || this.validateCardNumber(value) ? "" : "Card number must contain only numeric digits";
    } else if (this.activeTabModel === "restrictmobilenumber") {
      if (this.hasNonNumericChars(value)) {
        this.errorMessage = "Please enter only numeric inputs";
      } else if (!this.validateMobileNumber(value)) {
        this.errorMessage = "Mobile number must be exactly 10 digits";
      } else {
        this.errorMessage = "";
      }
    } else if (this.activeTabModel === "restrictdomain") {
      this.errorMessage = this.validateDomain(value);
    }
  }

}


