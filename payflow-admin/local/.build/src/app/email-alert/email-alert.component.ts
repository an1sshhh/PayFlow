import { Component, OnInit, inject, viewChild } from "@angular/core";

import { FormsModule } from "@angular/forms";
import { VmsCardComponent } from "../shared/components/layout-components/vms-card/vms-card.component";
import { VmsInputComponent } from "../shared/components/forms-components/vms-input/vms-input.component";
import { VmsSelectComponent } from "../shared/components/forms-components/vms-select/vms-select.component";
import { ChangeDetectorRef } from "@angular/core";
import { VmsButtonComponent } from "../shared/components/forms-components/vms-button/vms-button.component";
import { ApiService } from "../shared/services/api.service";
import { environment } from "../../environments/environment";
import {
  VmsTableComponent,
  TableColumn,
} from "../shared/components/data-components/vms-table/vms-table.component";
import { VmsModalComponent } from "../shared/components/layout-components/vms-modal/vms-modal.component";
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { color } from "echarts";
import { VmsToastComponent } from "../shared/components/notification-components/vms-toast/vms-toast.component";
@Component({
  selector: "app-email-alert",
  imports: [
    FormsModule,
    VmsCardComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsTableComponent,
    VmsModalComponent,
    VmsPaginationComponent,
    VmsToastComponent
],
  templateUrl: "./email-alert.component.html",
  styleUrl: "./email-alert.component.scss",
})
export class EmailAlertComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly API_URL = environment.apiUrl;
  private readonly cdr = inject(ChangeDetectorRef);

  // ViewChild references for clearing search in vms-select components
  readonly merchantSelect = viewChild<any>('merchantSelect');
  readonly statusSelect = viewChild<any>('statusSelect');
  readonly activeSelect = viewChild<any>('activeSelect');

  merchants: { mid: string; name: string }[] = [];
  options: { id: string; itemName: string }[] = [];
  searchMid: string = "";
  searchEmail: string = "";
  filteredConfigs: any[] = [];
  private filterTimeout: any;
  currentPage: number = 1;
  itemsPerPage: number = 10;

  // Toast properties
  showToast: boolean = false;
  toastMessage: string = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  // Toast methods
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.markForCheck();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.markForCheck();
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.markForCheck();
  }

  get paginatedConfigs(): any[] {
    const startIndex = (this.currentPage - 1) * this.itemsPerPage;
    const endIndex = startIndex + this.itemsPerPage;
    return this.filteredConfigs.slice(startIndex, endIndex);
  }

  // Status options
statusOptions: { id: string; itemName: string }[] = [];

  // Active/Inactive options
  activeOptions = [
    { id: true, itemName: "Active" },
    { id: false, itemName: "Inactive" },
  ];

  // Email management
  emailInput: string = "";
  emailList: string[] = [];
  selectedMerchants: any[] = [];
  selectedStatuses: any[] = [];

  // List of all configs
  allConfigs: any[] = [];
  editId: string | null = null;
  showEditModal = false;
  showViewModal = false;
  editRowId: string | null = null;
  viewData: any = null;

  // View modal table
  viewTableData: any[] = [];

viewColumns: TableColumn[] = [
  { key: "emailids", label: "Emails" },
  { key: "merchant_ids", label: "MID" },
  { key: "merchant_names", label: "Merchant Names" },
  { key: "statuses", label: "Txn status" },
  { key: "rules", label: "Alert Rules" },
  { key: "ruleCondition", label: "Rule Condition" },
  { key: "is_active", label: "Status", type: "badge" },
  { key: "createdAt", label: "Created At", type: "date", filterFormat: "short" },
  { key: "updatedAt", label: "Updated At", type: "date", filterFormat: "short" },
];
  editForm = {
    emailList: [] as string[],
    selectedMerchants: [] as any[],
    selectedStatuses: [] as any[],
    isActive: true as boolean | any,
     rules: [] as Array<{field: string, operator: string, value: any, startTime?: string, endTime?: string}>,
      ruleCondition: 'AND' as string | any
  };

  ruleFieldOptions = [
  { id: 'amount', itemName: 'Amount' },
  { id: 'time', itemName: 'Time' }
];

// Add condition options (AND/OR)
ruleConditionOptions = [
  { id: 'AND', itemName: 'AND' },
  { id: 'OR', itemName: 'OR' }
];
// Operator options for different field types
operatorOptions: any = {
  amount: [
    { id: '>', itemName: '>' },
    { id: '<', itemName: '<' },
    { id: '>=', itemName: '>=' },
    { id: '<=', itemName: '<=' },
    { id: '=', itemName: '=' },
    { id: '!=', itemName: '!=' }
  ],
  time: [
    { id: '>', itemName: '>' },
    { id: '<', itemName: '<' },
    { id: '>=', itemName: '>=' },
    { id: '<=', itemName: '<=' },
    { id: '=', itemName: '=' },
    { id: '!=', itemName: '!=' },
    { id: 'between', itemName: 'Between' }
  ]
};

  editEmailInput: string = "";
  modalMode: "add" | "edit" = "add";
  openAddModal() {
    this.modalMode = "add";
    this.showEditModal = true;
    this.editRowId = null;
    this.editForm = {
      emailList: [],
      selectedMerchants: [],
      selectedStatuses: [],
      isActive: true,
     rules: [],
    ruleCondition: 'AND' 
    };
    this.editEmailInput = "";
      this.allStatusesSelected = false;
    this.cdr.markForCheck();
  }
  addEditEmail(event?: KeyboardEvent | FocusEvent): void {
    // Add on Enter, comma, or blur
    if (event instanceof KeyboardEvent) {
      if (event.key !== "Enter" && event.key !== ",") {
        return;
      }
      event.preventDefault();
    }
     if (event instanceof FocusEvent) {
      const relatedTarget = event.relatedTarget as HTMLElement;
      if (relatedTarget && relatedTarget.classList.contains('remove-chip')) {
        return;
      }
    }
    // Accept comma-separated or single email
    const input = this.editEmailInput.trim();
    if (!input) {
      this.cdr.markForCheck();
      return;
    }
    // Split by comma, but allow single email
    const emails = input
      .split(",")
      .map((e) => e.trim())
      .filter((e) => e);
    let added = false;
    for (const email of emails) {
      if (
        !this.isValidEmail(email) ||
        this.editForm.emailList.includes(email)
      ) {
        continue;
      }
      this.editForm.emailList.push(email);
      added = true;
    }
    if (added) {
      this.editEmailInput = "";
    }
    this.cdr.markForCheck();
  }

  removeEditEmail(email: string): void {
    const index = this.editForm.emailList.indexOf(email);
    if (index > -1) {
      this.editForm.emailList.splice(index, 1);
    }
    this.cdr.markForCheck();
    this.cdr.detectChanges();
  }
  columns: TableColumn[] = [
    { key: "emailids", label: "Emails" },
    { key: "merchant_ids", label: "MID" },
    { key: "merchant_names", label: "Merchant Names" },
    { key: "statuses", label: "Txn Status" },
    { key: "is_active", label: "Status", type: "badge" },
    {
      key: "createdAt",
      label: "Created At",
      type: "date",
      filterFormat: "short",
    },
  ];

  tableActions = [
    { label: "Update", icon: "edit", action: "update" },
    { label: "Delete", icon: "delete", action: "delete" },
    { label: "View", icon: "view", action: "view" },
  ];

  ngOnInit(): void {
    this.loadmerchants();
    this.loadAllConfigs();
    this.loadStatusOptions();

  }

  loadAllConfigs(): void {
    this.apiService.get(this.API_URL + "/email-alert/list").subscribe({
      next: (res: any) => {
        if (res.status && Array.isArray(res.data)) {
          this.allConfigs = res.data.map((row: any) => ({
            ...row,
            id: row._id,
            emailids: Array.isArray(row.emailids)
              ? row.emailids.join(", ")
              : row.emailids,
            merchant_ids: Array.isArray(row.merchant_ids)
              ? row.merchant_ids.join(", ")
              : row.merchant_ids,
              merchant_names: Array.isArray(row.merchant_names)
              ? row.merchant_names.join(", ")
              : row.merchant_names,
            statuses: Array.isArray(row.statuses)
              ? row.statuses.join(", ")
              : row.statuses,
            is_active:
              row.is_active !== undefined
                ? row.is_active
                  ? "Active"
                  : "Inactive"
                : "Active",
          }));
        } else {
          this.allConfigs = [];
        }
        this.filteredConfigs = [...this.allConfigs];
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error("Error fetching configs:", err);
        this.allConfigs = [];
        this.filteredConfigs = [];
        this.cdr.markForCheck();
      },
    });
  }

  loadmerchants(): void {
    const payload = {
      model: "merchant",
      fields: ["mid", "name"],
    };
    this.apiService.post(this.API_URL + "/base/list", payload).subscribe({
      next: (res: any) => {
        this.merchants = res.data.items || [];
        this.options = this.merchants.map((merchant) => ({
          id: merchant.mid,
          itemName: merchant.name,
        }));
      },
      error: (err) => {
        console.error("Error fetching merchant data:", err);
        this.merchants = [];
        this.options = [];
      },
    });
  }

loadStatusOptions(): void {
    const payload = {
      model: "status_codes",
      fields: ["abbreviation", "desc"],
    };
    this.apiService.post(this.API_URL + "/base/list", payload).subscribe({
      next: (res: any) => {
        const statuses = res.data.items || [];
   
          this.statusOptions = [
        { id: 'SELECT_ALL', itemName: 'Select All' },
        ...statuses.map((statusObj: any) => ({
          id: statusObj.abbreviation,
          itemName: statusObj.abbreviation,
        }))
      ];
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error("Error fetching status options:", err);
        this.statusOptions = [];
        this.cdr.markForCheck();
      },
    });
  }

  private allStatusesSelected = false;
onStatusSelectionChange(selected: any[]): void {
  const SELECT_ALL_ID = 'SELECT_ALL';
  
  // Get all status IDs except SELECT_ALL
  const allStatusIds = this.statusOptions
    .filter(option => option.id !== SELECT_ALL_ID)
    .map(option => option.id);
  
  // Normalize current selection to IDs
  const selectedIds = selected.map((item: any) => 
    typeof item === 'string' ? item : item.id
  );
  
  // Check if SELECT_ALL is in the current click
  const hasSelectAll = selectedIds.includes(SELECT_ALL_ID);
  
  // Check if SELECT_ALL was previously selected (all statuses were selected)
  const wasAllSelected = this.allStatusesSelected;
  
  // Filter out SELECT_ALL from the selection
  const statusesOnly = selectedIds.filter(id => id !== SELECT_ALL_ID);
  
  if (hasSelectAll) {
    if (wasAllSelected) {
      // User clicked SELECT_ALL when all were already selected -> DESELECT ALL
      this.editForm.selectedStatuses = [];
      this.allStatusesSelected = false;
    } else {
      // User clicked SELECT_ALL to select all -> SELECT ALL
      this.editForm.selectedStatuses = [SELECT_ALL_ID, ...allStatusIds];
      this.allStatusesSelected = true;
    }
  } else if (wasAllSelected && statusesOnly.length === allStatusIds.length) {
    // SELECT_ALL was removed but all items are still there
    // This means user clicked SELECT_ALL to deselect -> DESELECT ALL
    this.editForm.selectedStatuses = [];
    this.allStatusesSelected = false;
  } else if (!wasAllSelected && statusesOnly.length === allStatusIds.length) {
    // All items manually selected without SELECT_ALL being clicked before
    // Add SELECT_ALL checkbox
    this.editForm.selectedStatuses = [SELECT_ALL_ID, ...allStatusIds];
    this.allStatusesSelected = true;
  } else {
    // Partial selection
    this.editForm.selectedStatuses = statusesOnly;
    this.allStatusesSelected = false;
  }
  
  this.cdr.markForCheck();
}


  // Validate email format
  isValidEmail(email: string): boolean {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    this.cdr.markForCheck();
    return emailRegex.test(email.trim());
  }

  // Add email to list (handles Enter key or comma)
  addEmail(event?: KeyboardEvent): void {
    if (event && event.key !== "Enter" && event.key !== ",") {
      return;
    }

    if (event) {
      event.preventDefault();
    }

    const email = this.emailInput.trim().replace(/,$/g, ""); // Remove trailing comma

    if (!email) {
      return;
    }

    if (!this.isValidEmail(email)) {
      this.cdr.markForCheck();

      return;
    }

    this.emailList.push(email);
    this.cdr.markForCheck();
    this.emailInput = "";
  }

  // Remove email from list
  removeEmail(email: string): void {
    this.emailList = this.emailList.filter((e) => e !== email);
  }

  // Handle paste event for multiple emails
  onEmailPaste(event: ClipboardEvent): void {
    event.preventDefault();
    const pastedText = event.clipboardData?.getData("text") || "";

    // Split by comma, semicolon, space, or newline
    const emails = pastedText.split(/[,;\s\n]+/).filter((e) => e.trim());

    emails.forEach((email) => {
      const trimmedEmail = email.trim();
      if (
        this.isValidEmail(trimmedEmail) &&
        !this.emailList.includes(trimmedEmail)
      ) {
        this.emailList.push(trimmedEmail);
      }
    });
  }

  filterTable(): void {
    // Clear any existing timeout
    if (this.filterTimeout) {
      clearTimeout(this.filterTimeout);
    }

    // Debounce the filter to avoid too many API calls
    this.filterTimeout = setTimeout(() => {
      const mid = (this.searchMid || "").trim();
      const email = (this.searchEmail || "").trim();

      // If both fields are empty, always show all data immediately
      if (!mid && !email) {
        this.filteredConfigs = [...this.allConfigs];
        this.cdr.markForCheck();
        this.cdr.detectChanges();
        return;
      }

      // Build payload for API filter
      const payload: any = {};
      if (mid) payload.merchant_id = mid;
      if (email) payload.email_id = email;

      this.apiService
        .post(this.API_URL + "/email-alert/filter", payload)
        .subscribe({
          next: (res: any) => {
            if (res.status && Array.isArray(res.data)) {
              this.filteredConfigs = res.data.map((row: any) => ({
                ...row,
                id: row._id,
                emailids: Array.isArray(row.emailids)
                  ? row.emailids.join(", ")
                  : row.emailids,
                merchant_ids: Array.isArray(row.merchant_ids)
                  ? row.merchant_ids.join(", ")
                  : row.merchant_ids,
                   merchant_names: Array.isArray(row.merchant_names)
                  ? row.merchant_names.join(", ")
                  : row.merchant_names || "",
                statuses: Array.isArray(row.statuses)
                  ? row.statuses.join(", ")
                  : row.statuses,
                is_active:
                  row.is_active !== undefined
                    ? row.is_active
                      ? "Active"
                      : "Inactive"
                    : "Active",
              }));
            } else {
              this.filteredConfigs = [];
            }
            this.cdr.markForCheck();
          },
          error: (err: any) => {
            console.error("Filter error:", err);
            this.filteredConfigs = [];
            this.cdr.markForCheck();
          },
        });
    }, 300); // 300ms debounce
  }

  // Handle merchant selection
  onMerchantChange(selected: any): void {
    this.selectedMerchants = selected;
  }

  // Handle status selection
  onStatusChange(selected: any): void {
    this.selectedStatuses = selected;
  }

  // Save configuration
  saveEmailAlert(): void {
    // If in edit mode, call update API
    if (this.editId) {
      const payload = {
        emailids: this.emailList,
        merchant_ids: this.selectedMerchants.map((m: any) => m.id || m),
        statuses: this.selectedStatuses.map((s: any) => s.id || s),
        template_id: "Email-Alert",
      };
      // Use POST for update
      this.apiService
        .post(this.API_URL + "/email-alert/update/" + this.editId, payload)
        .subscribe({
          next: (res: any) => {
            if (res.status) {
              this.showSuccessToast('Configuration updated successfully!');
              this.resetForm();
              this.loadAllConfigs();
              this.editId = null;
            } else {
              this.showErrorToast(res.message || 'Failed to update configuration');
            }
          },
          error: (err) => {
            this.showErrorToast('Error updating configuration');
          },
        });
      return;
    }
    // Add flow (create new config)
    // Try to add any pending email in the input field
    if (this.emailInput.trim()) {
      this.cdr.markForCheck();
      const email = this.emailInput.trim();
      if (this.isValidEmail(email) && !this.emailList.includes(email)) {
        this.emailList.push(email);
        this.emailInput = "";
      }
    }
    if (this.emailList.length === 0) {
      this.showErrorToast('Please add at least one email address');
      return;
    }
    if (this.selectedMerchants.length === 0) {
      this.showErrorToast('Please select at least one merchant');
      return;
    }
    const payload = {
      emailids: this.emailList,
      merchant_ids: this.selectedMerchants.map((m: any) => m.id || m),
      statuses: this.selectedStatuses.map((s: any) => s.id || s),
      template_id: "Email-Alert",
    };
  
    // Call API to save
    this.apiService
      .post(this.API_URL + "/email-alert/save", payload)
      .subscribe({
        next: (res: any) => {
          if (res.status) {
            this.showSuccessToast('Configuration saved successfully!');
            this.resetForm();
            this.loadAllConfigs();
          } else {
            this.showErrorToast(res.message || 'Failed to save configuration');
          }
        },
        error: (err) => {
          console.error("Error saving email alert:", err);
          this.showErrorToast('Error saving configuration');
        },
      });
  }

  // Handle table actions
  onTableAction(event: { option: any; row: any }) {
    if (event.option.action === "delete") {
      if (confirm("Are you sure you want to delete this configuration?")) {
        this.apiService
          .delete(this.API_URL + "/email-alert/delete/" + event.row.id)
          .subscribe({
            next: (res: any) => {
              if (res.status) {
                this.showSuccessToast('Configuration deleted successfully!');
                this.loadAllConfigs();
              } else {
                this.showErrorToast(res.message || 'Failed to delete configuration');
              }
              this.cdr.markForCheck();
            },
            error: (err) => {
              this.showErrorToast('Error deleting configuration');
              this.cdr.markForCheck();
            },
          });
      }
    } else if (event.option.action === "update") {
      // Open modal and prefill data for edit
      const config = event.row;
      this.modalMode = "edit";
      this.editRowId = config.id;
      this.editForm.emailList = (config.emailids || "")
        .split(",")
        .map((e: string) => e.trim())
        .filter((e: string) => e);
      this.editForm.selectedMerchants = (config.merchant_ids || "")
        .split(",")
        .map((m: string) => m.trim())
        .filter((m: string) => m);
      this.editForm.selectedStatuses = (config.statuses || "")
        .split(",")
        .map((s: string) => s.trim())
        .filter((s: string) => s);
      // Convert 'Active'/'Inactive' text back to boolean
      this.editForm.isActive =
        config.is_active === "Active" || config.is_active === true;
        // Load rules if they exist
  this.editForm.rules = config.rules || [];
  this.editForm.ruleCondition = config.ruleCondition || 'AND';
  
      this.editEmailInput = "";
      this.showEditModal = true;
      this.cdr.markForCheck();
    } else if (event.option.action === "view") {
      // Open view modal with data table
     const config = event.row;
  
  // Format rules for display
  let rulesDisplay = 'No rules';
  if (config.rules && config.rules.length > 0) {
    rulesDisplay = config.rules.map((rule: any, index: number) => {
      let ruleText = `${index + 1}. ${rule.field} ${rule.operator}`;
      if (rule.field === 'time' && rule.operator === 'between') {
        ruleText += ` ${rule.startTime} - ${rule.endTime}`;
      } else {
        ruleText += ` ${rule.value}`;
      }
      return ruleText;
    }).join(' | ');
  }
      // Prepare single row table data
      this.viewTableData = [{
        emailids: config.emailids,
        merchant_ids: config.merchant_ids,
        merchant_names: config.merchant_names,
        statuses: config.statuses,
        is_active: config.is_active,
        createdAt: config.createdAt,
        updatedAt: config.updatedAt,
        rules: rulesDisplay,
        ruleCondition: config.ruleCondition || 'AND'
      }];

      this.showViewModal = true;
      this.cdr.markForCheck();
    }
  }

  closeEditModal() {
    this.showEditModal = false;
    this.editRowId = null;
    this.editForm = {
      emailList: [],
      selectedMerchants: [],
      selectedStatuses: [],
      isActive: true,
      rules: [],
    ruleCondition: 'AND' 
    };
    this.editEmailInput = "";
      this.allStatusesSelected = false;
    
    // Clear search fields in vms-select components
    this.clearSelectSearchFields();
    
    this.cdr.markForCheck();
  }

  closeViewModal() {
    this.showViewModal = false;
    this.viewData = null;
    this.viewTableData = [];
    this.cdr.markForCheck();
  }

  updateConfigFromModal() {
    if (!this.editRowId) return;

    // Try to add any pending email in the input field first
    if (this.editEmailInput.trim()) {
      const input = this.editEmailInput.trim();
      const emails = input
        .split(",")
        .map((e) => e.trim())
        .filter((e) => e);
      for (const email of emails) {
        if (
          this.isValidEmail(email) &&
          !this.editForm.emailList.includes(email)
        ) {
          this.editForm.emailList.push(email);
        }
      }
      this.editEmailInput = "";
    }

    const payload = {
  emailids: this.editForm.emailList,
  merchant_ids: this.editForm.selectedMerchants.map((m: any) =>
    typeof m === "string" ? m : m.id
  ),
  statuses: this.editForm.selectedStatuses
  .filter((s: any) => (typeof s === "string" ? s : s.id) !== 'SELECT_ALL')
  .map((s: any) => typeof s === "string" ? s : s.id),
  template_id: "Email-Alert",
  is_active:
    typeof this.editForm.isActive === "object"
      ? this.editForm.isActive.id
      : this.editForm.isActive,
  rules: this.editForm.rules.map(rule => ({
    field: this.getFieldValue(rule.field),
    operator: this.getOperatorValue(rule.operator),
    value: rule.value,
    startTime: rule.startTime,
    endTime: rule.endTime
  })),
  ruleCondition: typeof this.editForm.ruleCondition === 'object' 
    ? this.editForm.ruleCondition.id 
    : this.editForm.ruleCondition
};

    this.apiService
      .post(this.API_URL + "/email-alert/update/" + this.editRowId, payload)
      .subscribe({
        next: (res: any) => {
          if (res.status) {
            this.showSuccessToast('Configuration updated successfully!');
            this.closeEditModal();
            this.loadAllConfigs();
          } else {
            this.showErrorToast(res.message || 'Failed to update configuration');
          }
          this.cdr.markForCheck();
        },
        error: (err) => {
          this.showErrorToast('Error updating configuration');
          this.cdr.markForCheck();
        },
      });
  }

  addConfigFromModal() {
    // Try to add any pending email in the input field first
    if (this.editEmailInput.trim()) {
      const input = this.editEmailInput.trim();
      const emails = input
        .split(",")
        .map((e) => e.trim())
        .filter((e) => e);
      for (const email of emails) {
        if (
          this.isValidEmail(email) &&
          !this.editForm.emailList.includes(email)
        ) {
          this.editForm.emailList.push(email);
        }
      }
      this.editEmailInput = "";
    }

    // Validate
    if (this.editForm.emailList.length === 0) {
      this.showErrorToast('Please add at least one email address');
      this.cdr.markForCheck();
      return;
    }
    if (this.editForm.selectedMerchants.length === 0) {
      this.showErrorToast('Please select at least one merchant');
      this.cdr.markForCheck();
      return;
    }
  const payload = {
  emailids: this.editForm.emailList,
  merchant_ids: this.editForm.selectedMerchants.map((m: any) =>
    typeof m === "string" ? m : m.id
  ),
 statuses: this.editForm.selectedStatuses
  .filter((s: any) => (typeof s === "string" ? s : s.id) !== 'SELECT_ALL')
  .map((s: any) => typeof s === "string" ? s : s.id),
  template_id: "Email-Alert",
  is_active:
    typeof this.editForm.isActive === "object"
      ? this.editForm.isActive.id
      : this.editForm.isActive,
  rules: this.editForm.rules.map(rule => ({
    field: this.getFieldValue(rule.field),
    operator: this.getOperatorValue(rule.operator),
    value: rule.value,
    startTime: rule.startTime,
    endTime: rule.endTime
  })),
  ruleCondition: typeof this.editForm.ruleCondition === 'object' 
    ? this.editForm.ruleCondition.id 
    : this.editForm.ruleCondition
};

    this.apiService
      .post(this.API_URL + "/email-alert/save", payload)
      .subscribe({
        next: (res: any) => {
          if (res.status) {
            this.showSuccessToast('Configuration added successfully!');
            this.closeEditModal();
            this.loadAllConfigs();
          } else {
            this.showErrorToast(res.message || 'Failed to add configuration');
          }
          this.cdr.markForCheck();
        },
        error: (err) => {
          this.showErrorToast('Error adding configuration');
          this.cdr.markForCheck();
        },
      });
  }

  resetForm(): void {
    this.emailList = [];
    this.emailInput = "";
    this.selectedMerchants = [];
    this.selectedStatuses = [];
    this.clearSelectSearchFields();
    this.cdr.markForCheck();
  }

  /**
   * Helper method to clear search fields in all vms-select components
   */
  private clearSelectSearchFields(): void {
    const merchantSelect = this.merchantSelect();
    if (merchantSelect && merchantSelect.clearSearch) {
      merchantSelect.clearSearch();
    }
    const statusSelect = this.statusSelect();
    if (statusSelect && statusSelect.clearSearch) {
      statusSelect.clearSearch();
    }
    const activeSelect = this.activeSelect();
    if (activeSelect && activeSelect.clearSearch) {
      activeSelect.clearSearch();
    }
  }

  resetFilters(): void {
    this.searchMid = "";
    this.searchEmail = "";
    this.currentPage = 1;
    this.filteredConfigs = [...this.allConfigs];
    this.cdr.markForCheck();
  }

  onPageChange(page: number): void {
    this.currentPage = page;
    this.cdr.markForCheck();
  }

  /**
 * Add a new alert rule
 */
addAlertRule(): void {
 this.editForm.rules.push({
    field: '',
    operator: '',
    value: '',
    startTime: '',
    endTime: ''
  });
  this.cdr.markForCheck();
}

/**
 * Delete an alert rule
 */
deleteAlertRule(index: number): void {
  this.editForm.rules.splice(index, 1);
  this.cdr.markForCheck();
}

/**
 * Helper to get field value (handles both string and object)
 */
getFieldValue(field: string | any): string {
  return typeof field === 'object' && field ? field.id : field;
}

/**
 * Helper to get operator value (handles both string and object)
 */
getOperatorValue(operator: string | any): string {
  return typeof operator === 'object' && operator ? operator.id : operator;
}

/**
 * Get operator options based on field type
 */
getOperatorOptions(field: string | any): any[] {
  const fieldValue = this.getFieldValue(field);
  
  if (!fieldValue) {
    return [];
  }
  
  return this.operatorOptions[fieldValue] || [];
}

/**
 * Handle rule field change
 */
onRuleFieldChange(rule: any): void {
  // Reset operator and value when field changes
  rule.operator = '';
  rule.value = '';
  rule.startTime = '';
  rule.endTime = '';
  this.cdr.markForCheck();
}
}