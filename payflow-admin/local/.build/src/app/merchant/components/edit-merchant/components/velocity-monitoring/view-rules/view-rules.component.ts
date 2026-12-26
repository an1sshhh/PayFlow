import {
  ChangeDetectorRef,
  Component,
  inject,
  Input,
  OnChanges,
  SimpleChanges,
  input,
  output
} from "@angular/core";

import { VmsInputComponent } from "../../../../../../shared/components/forms-components/vms-input/vms-input.component";
import {
  TableColumn,
  VmsTableComponent,
} from "../../../../../../shared/components/data-components/vms-table/vms-table.component";
import { VmsButtonComponent } from "../../../../../../shared/components/forms-components/vms-button/vms-button.component";
import { ApiService } from "../../../../../../shared/services/api.service";
import { BackendService } from "../../../../../../shared/services/backend.service";
import { ActivityLogService } from "../../../../../../shared/services/activity-log.service";
import { ActivatedRoute } from "@angular/router";
import { VmsPaginationComponent } from "../../../../../../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { countryToName } from "../country-utils";
import { VmsSpinnerComponent } from "../../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component";
import { VmsModalComponent } from "../../../../../../shared/components/layout-components/vms-modal/vms-modal.component";
import { AddRuleComponent } from "../add-rule/add-rule.component";
import { EditBinRuleComponent } from "./edit-bin-rule/edit-bin-rule.component";
import { EditIpRuleComponent } from "./edit-ip-rule/edit-ip-rule.component";
import {
  VmsConfirmationDialogComponent,
  ConfirmationConfig,
} from "../../../../../../shared/components/notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component";


@Component({
  selector: "app-view-rules",
  imports: [
    VmsInputComponent,
    VmsTableComponent,
    VmsButtonComponent,
    VmsPaginationComponent,
    VmsSpinnerComponent,
    VmsModalComponent,
    AddRuleComponent,
    EditBinRuleComponent,
    EditIpRuleComponent,
    VmsConfirmationDialogComponent
],
  templateUrl: "./view-rules.component.html",
  styleUrl: "./view-rules.component.scss",
})

export class ViewRulesComponent implements OnChanges {
  readonly onCancel = output<any>(); //NOSONAR
  readonly onSave = output<any>(); //NOSONAR
  readonly id = input<string | null>(null);
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() type!: string;
  readonly title = input.required<string>();
  readonly isPayout = input<boolean>(false);
  readonly merchantName = input<string>('');

  private readonly apiService = inject(ApiService);
  private readonly backendService = inject(BackendService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly route = inject(ActivatedRoute);
  private readonly activityLog = inject(ActivityLogService);
  isEditModalOpen = false;
  searchTerm = "";
  originalDataList: any[] = [];
  datalist: any[] = [];
  paginatedDataList: any[] = [];
  columns: TableColumn[] = [];
  editData: any = null;
  tableOptions = [
     {
      label: 'Edit',
      binding: ['id'],
      icon: 'edit'
    },
    {
      label: 'Delete',
      binding: ['id'],
      icon: 'delete'
    }
  ];
  isLoading = false;
  isDeleting = false; // Loading state for delete operation

  // Delete confirmation dialog (replaces the native browser confirm)
  showDeleteConfirm = false;
  deleteConfirmConfig: ConfirmationConfig = {
    title: 'Delete Rule',
    message: 'Are you sure you want to delete this rule?',
    confirmText: 'Delete',
    cancelText: 'Cancel',
    type: 'warning',
    showIcon: true,
  };
  private pendingDeleteId: number | null = null;

  // Currency code → name, used to label Allowed Currencies (allowed_currencies) rows
  private currencyNames = new Map<string, string>();

  // Pagination properties
  currentPage = 1;
  pageSize = 10;
  totalRecords = 0;

  customer = {
    _id: "",
    monitoring: {
      whitelistipaddress: [],
      restrictusercountry: [],
      restrictissuercountry: [],
      restrictbinrange: [],
      restrictcard: [],
      restrictemail: [],
      restrictdomain: [],
      restrictmobilenumber: [],
      restrictupi: [],
      allowed_currencies: [],
    },
  };

  ngOnChanges(changes: SimpleChanges): void {
    if (changes["type"] && this.type && this.id()) {
      // Clear ALL data immediately when component inputs change
      this.clearAllData();
      this.isLoading = true;
      this.cdr.detectChanges();

      // Then load new data
      if (this.type === "allowed_currencies") {
        this.loadCurrencyNames(() => this.loadRules(this.type));
      } else {
        this.loadRules(this.type);
      }
    }
  }

  /**
   * Fetch the currency master (same source as Base Currency) so stored codes can be shown with names.
   * The callback always runs, even when the lookup fails, so the table still renders the codes.
   */
  private loadCurrencyNames(done: () => void): void {
    this.backendService.listData({ model: "currencies", fields: ["code", "name"] }).subscribe({
      next: (response: unknown) => {
        const payload = (response as { data?: unknown } | null)?.data ?? response;
        const items = (payload as { items?: unknown } | null)?.items;
        const currencies = Array.isArray(items) ? (items as { code: string; name: string }[]) : [];
        this.currencyNames = new Map(currencies.map((currency) => [currency.code, currency.name]));
        done();
      },
      error: () => done(),
    });
  }

  private clearAllData(): void {
    this.datalist = [];
    this.originalDataList = [];
    this.paginatedDataList = [];
    this.searchTerm = "";
    this.currentPage = 1;
    this.totalRecords = 0;
    this.columns = [];
  }

  private loadRules(type: string) {
    this.isLoading = true;

    this.apiService.get("/merchant/velocity/byid/" + this.id()).subscribe({
      next: (res: any) => {
        const monitoring = res.data[this.isPayout() ? 'payout_monitoring' : 'monitoring'] || {};

        this.customer._id = this.id() ?? "";
        this.customer.monitoring = monitoring;

        const rawData = monitoring[type] || [];

        // Set columns based on type
        if (type === "restrictbinrange") {
          this.columns = [
            { key: "from", label: "From" },
            { key: "to", label: "To" },
            { key: "cardType", label: "Card Type" },
            { key: "scheme", label: "Scheme" },
            { key: "type", label: "Type" },
            {
              key: "status",
              label: "Status",
              type: "badge",
              badgeMapping: {
                colors: {
                  "Allow": "active",
                  "Block": "rejected",
                  "Inactive": "orange"
                }
              }
            },
            { key: "description", label: "Description" },
            { key: "dynamicDescriptorSupport", label: "Dynamic Descriptor" },
          ];

          this.originalDataList = rawData.map((item: any, idx: number) => ({
            id: idx + 1,
            from: item.from,
            to: item.to,
            // Normalise status: handles string 'active'/'blocked'/'inactive' (new),
            // boolean true/false (legacy), and display strings 'Allow'/'Block'/'Inactive'
            status: (() => {
              const s = item.status;
              if (s === 'inactive' || s === 'Inactive') return 'Inactive';
              if (s === true || s === 'active' || s === 'Allow') return 'Allow';
              return 'Block'; // false, 'blocked', 'Block', or anything else
            })(),
            cardType: item.cardType || '',
            scheme: item.scheme || '',
            type: item.type || '',
            description: item.description || '',
            dynamicDescriptorSupport: item.dynamic_descriptor_support_bin === true ? 'Yes' : 'No',
            fullData: item
          }));
        } else {
          this.columns = [{ key: "name", label: "Name" }];

          if (type === "allowed_currencies") {
            this.columns = [
              { key: "name", label: "Currency Code" },
              { key: "currency_name", label: "Currency Name" }
            ];
          }

          if (type === "whitelistipaddress") {
            this.columns = [
              { key: "name", label: "IP Address" },
              { key: "range_end", label: "Range End" },
              { key: "status", label: "Status", type: "badge", badgeMapping: { colors: { "Active": "active", "Inactive": "rejected" } } }
            ];
          }

          this.originalDataList = rawData.map((item: any, idx: number) => ({
            id: idx + 1,
            // Countries are stored as ISO codes (e.g. "IN"); display the full name (e.g. "India").
            // Legacy full-name values are shown as-is.
            name: (type === "restrictusercountry" || type === "restrictissuercountry")
              ? countryToName(item.value)
              : item.value,
            range_end: item.range_end || '',
            currency_name: type === "allowed_currencies" ? (this.currencyNames.get(item.value) ?? '') : '',
            status: item.status || (type === "whitelistipaddress" ? "Active" : "Blocked"),
            fullData: item,
          }));
        }

        this.datalist = [...this.originalDataList];
        this.totalRecords = this.datalist.length;
        this.currentPage = 1;
        this.updatePaginatedData();
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Error fetching rules:", err);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  onSearchTermChange(event: any) {
    this.searchTerm = event;
    this.applySearchFilter();
    this.totalRecords = this.datalist.length;
    this.currentPage = 1;
    this.updatePaginatedData();
    this.cdr.detectChanges();
  }

  updatePaginatedData() {
    const startIndex = (this.currentPage - 1) * this.pageSize;
    const endIndex = startIndex + this.pageSize;
    this.paginatedDataList = this.datalist.slice(startIndex, endIndex);
  }

  onPageChange(event: { page: number; pageSize: number }) {
    this.currentPage = event.page;
    this.pageSize = event.pageSize;
    this.updatePaginatedData();
    this.cdr.detectChanges();
  }

  actionClicked(event: any) {
    if(event.option.label === 'Delete') {
      this.requestDelete(event.row.id);
    }else if(event.option.label === 'Edit') {
      this.isEditModalOpen = true;
      this.editData = event.row;
      this.originalDataList.filter(item => {
        if(item.id === event.row.id) {
          this.editData.fullData = item.fullData;
        }
      });
      this.cdr.detectChanges();
    }
  }

  /** Open the confirmation dialog for the selected row. */
  requestDelete(id: number): void {
    this.pendingDeleteId = id;
    const row = this.originalDataList.find((item) => item.id === id);
    const label = row?.name ?? row?.from;
    this.deleteConfirmConfig = {
      ...this.deleteConfirmConfig,
      message: label
        ? `Are you sure you want to delete "${label}"? This action cannot be undone.`
        : 'Are you sure you want to delete this rule?',
    };
    this.showDeleteConfirm = true;
    this.cdr.detectChanges();
  }

  onConfirmDelete(): void {
    this.showDeleteConfirm = false;
    const id = this.pendingDeleteId;
    this.pendingDeleteId = null;
    if (id !== null) {
      this.delete(id);
    }
  }

  onCancelDelete(): void {
    this.showDeleteConfirm = false;
    this.pendingDeleteId = null;
    this.cdr.detectChanges();
  }

  delete(id: number) {
    // Always look up the item in originalDataList (full unfiltered list)
    // to avoid the bug where deleting during search would wipe non-matching entries.
    const itemToDelete = this.originalDataList.find((item) => item.id === id);

    if (!itemToDelete) {
      console.warn("Item not found for deletion");
      return;
    }

    const digits = itemToDelete?.fullData?.from || "";
    const digitsTo = itemToDelete?.fullData?.to || "";

    this.isDeleting = true;

    // Build a snapshot of monitoring WITHOUT the deleted item for the API payload.
    // CRITICAL: Use originalDataList (full list), NOT datalist (filtered by search).
    // Using datalist would discard all items that don't match the current search term.
    const listAfterDelete = this.originalDataList.filter((item) => item.id !== id);

    // Build the monitoring payload preserving all fields (cardType, scheme, type)
    const monitoringPayload: any = { ...this.customer.monitoring };

    if (this.type === "restrictbinrange") {
      monitoringPayload[this.type] = listAfterDelete.map((item) => ({
        from: item.from,
        to: item.to,
        // Convert display label back to storage value for the monitoring array
        status: item.status === 'Inactive' ? 'inactive'
          : (item.status === 'Allow' ? 'active' : 'blocked'),
        cardType: item.fullData?.cardType ?? item.cardType ?? '',
        scheme: item.fullData?.scheme ?? item.scheme ?? '',
        type: item.fullData?.type ?? item.type ?? '',
        description: item.fullData?.description ?? item.description ?? '',
        dynamic_descriptor_support_bin: item.fullData?.dynamic_descriptor_support_bin === true,
      }));
    } else {
      monitoringPayload[this.type] = listAfterDelete.map((item) => {
        // Use the raw stored value (fullData.value) so ISO codes are preserved on delete.
        // item.name may be a display label (e.g. full country name) and must not be persisted.
        if (this.type === 'whitelistipaddress') {
          const entry: any = { value: item.fullData?.value ?? item.name, status: item.status || 'Active' };
          if (item.range_end) {
            entry.range_end = item.range_end;
          }
          return entry;
        }
        return { value: item.fullData?.value ?? item.name };
      });
    }

    // Clean up unusable restrictcard entries before sending — e.g. rows whose
    // stored value failed to decrypt and came back as a hex blob.
    //
    // NOTE: this bound is DELIBERATELY wider than the 13-16 digit rule enforced on
    // input by AddRuleComponent, and must stay that way. This filter runs on every
    // delete of ANY rule type (pay-in and pay-out) and silently drops whatever it
    // does not match, so narrowing it to 13-16 would permanently destroy cards
    // saved under the older 10-19 rule the next time an admin deletes an unrelated
    // rule. The other two writers of this array (AddRuleComponent.createRules and
    // the BIN Config page) pass legacy entries through untouched; this one must too.
    if (monitoringPayload.restrictcard && Array.isArray(monitoringPayload.restrictcard)) {
      monitoringPayload.restrictcard = monitoringPayload.restrictcard.filter((item: any) => {
        return item?.value && /^[0-9]{10,19}$/.test(String(item.value));
      });
    }

    this.apiService
      .post("/base/create", {
        model: "merchant",
        data: { _id: this.customer._id, [this.isPayout() ? 'payout_monitoring' : 'monitoring']: monitoringPayload },
        deleteBinData: { digits: digits, digitsTo: digitsTo },
      })
      .subscribe({
        next: (res: any) => {
          this.isDeleting = false;
          if (res.status === true) {
            // API confirmed success — now update the UI
            this.originalDataList = listAfterDelete;
            this.customer.monitoring = monitoringPayload;

            // Re-apply current search filter to update datalist correctly
            this.applySearchFilter();

            this.onSave.emit({ status: true, message: "Rule deleted successfully" });

            // Update pagination after delete
            this.totalRecords = this.datalist.length;

            // If current page is now empty and not the first page, go to previous page
            const startIndex = (this.currentPage - 1) * this.pageSize;
            if (startIndex >= this.datalist.length && this.currentPage > 1) {
              this.currentPage--;
            }

            this.updatePaginatedData();
          } else {
            // API returned a non-success status — keep UI unchanged and show error
            this.onSave.emit({ status: false, message: res.message || "Error deleting rule. Please try again." });
          }
          this.cdr.detectChanges();
        },
        error: (err) => {
          console.error("Error deleting rule:", err);
          this.isDeleting = false;
          // UI is unchanged since we did not mutate it before the call
          this.onSave.emit({ status: false, message: err?.error?.message || "Error deleting rule. Please try again." });
          this.cdr.detectChanges();
        },
      });
  }

  /**
   * Re-applies the current search filter to datalist from originalDataList.
   * Used after mutations (delete) to keep the filtered view in sync.
   */
  private applySearchFilter(): void {
    const term = this.searchTerm.trim().toLowerCase();

    if (!term) {
      this.datalist = [...this.originalDataList];
    } else if (this.type === "restrictbinrange") {
      this.datalist = this.originalDataList.filter(
        (item: any) =>
          (item.from || "").toLowerCase().includes(term) ||
          (item.to || "").toLowerCase().includes(term)
      );
    } else if (this.type === "whitelistipaddress") {
      // Match against both the IP address and its Range End
      this.datalist = this.originalDataList.filter(
        (item: any) =>
          (item.name || "").toLowerCase().includes(term) ||
          (item.range_end || "").toLowerCase().includes(term)
      );
    } else {
      this.datalist = this.originalDataList.filter((item: any) =>
        (item.name || "").toLowerCase().includes(term) ||
        (item.currency_name || "").toLowerCase().includes(term) ||
        // Allow searching by the raw stored value too (e.g. ISO code "IN")
        String(item.fullData?.value ?? '').toLowerCase().includes(term)
      );
    }
  }

  closeModal() {
    this.onCancel.emit(undefined);
  }

  closeEditModal(): void {
    this.isEditModalOpen = false;
    this.editData = null;
    this.cdr.detectChanges();
  }
  
  onEditSave(event: any): void {
    if (event.status === true) {
      this.onSave.emit({ status: true, message: event.message });
      this.isEditModalOpen = false;
      this.editData = null;
      // Reload the rules to reflect the changes immediately
      this.loadRules(this.type);
      this.cdr.detectChanges();
    } else {
      this.onSave.emit({ status: false, message: event.message });
    }
  }

  /**
   * Download existing BINs as CSV
   * Only applicable for restrictbinrange type
   */
  downloadBINsAsCSV(): void {
    if (this.type !== "restrictbinrange") {
      return;
    }
    if (this.originalDataList.length === 0) {
      this.onSave.emit({ status: false, message: "No BINs found to export for this merchant" });
      return;
    }

    try {
      // Build CSV content with headers
      let csvContent = '"From Card","To Card","Status","Card Type","Scheme","Type","Description","Dynamic Descriptor Support"\n';

      // Add data rows
      this.originalDataList.forEach((row) => {
        const cells = [
          this.escapeCSV(String(row.from || "")),
          this.escapeCSV(String(row.to || "")),
          this.escapeCSV(String(row.status || "")),
          this.escapeCSV(String(row.cardType || "")),
          this.escapeCSV(String(row.scheme || "")),
          this.escapeCSV(String(row.type || "")),
          this.escapeCSV(String(row.description || "")),
          this.escapeCSV(String(row.dynamicDescriptorSupport || "No")),
        ];
        csvContent += cells.join(",") + "\n";
      });

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
      const prefix = this.merchantName() ? `${this.merchantName().replace(/\s+/g, '_')}-` : '';
      const fileName = `${prefix}bin-rules-export-${timestamp}.csv`;
      this.downloadCSVFile(csvContent, fileName);
      this.logExportActivity("Exported BIN ranges", this.originalDataList.length, fileName);
    } catch (error) {
      console.error("Error downloading BINs as CSV:", error);
    }
  }

  /**
   * Download existing whitelisted IPs as CSV.
   * Only applicable for whitelistipaddress type.
   */
  downloadIPsAsCSV(): void {
    if (this.type !== "whitelistipaddress") {
      return;
    }
    if (this.originalDataList.length === 0) {
      this.onSave.emit({ status: false, message: "No IPs found to export for this merchant" });
      return;
    }

    try {
      // Build CSV content with headers
      let csvContent = '"IP Address","Range End","Status"\n';

      // Add data rows
      this.originalDataList.forEach((row) => {
        const cells = [
          this.escapeCSV(String(row.name || "")),
          this.escapeCSV(String(row.range_end || "")),
          this.escapeCSV(String(row.status || "Active")),
        ];
        csvContent += cells.join(",") + "\n";
      });

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, -5);
      const prefix = this.merchantName() ? `${this.merchantName().replace(/\s+/g, '_')}-` : '';
      const fileName = `${prefix}whitelisted-ips-export-${timestamp}.csv`;
      this.downloadCSVFile(csvContent, fileName);
      this.logExportActivity("Exported whitelisted IPs", this.originalDataList.length, fileName);
    } catch (error) {
      console.error("Error downloading IPs as CSV:", error);
    }
  }

  /**
   * Trigger a browser download for the given CSV content.
   */
  private downloadCSVFile(csvContent: string, fileName: string): void {
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);

    link.setAttribute("href", url);
    link.setAttribute("download", fileName);
    link.style.visibility = "hidden";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  /**
   * Generic export for all monitoring types (except restrictbinrange which has its own)
   */
  downloadRulesAsCSV(): void {
    if (this.type === 'restrictbinrange') {
      // BIN range uses its own export method
      this.downloadBINsAsCSV();
      return;
    }

    if (this.originalDataList.length === 0) {
      this.onSave.emit({ status: false, message: `No records found to export for this merchant` });
      return;
    }

    try {
      // Build CSV content with headers based on type
      let csvContent = '';
      let fileName = '';

      if (this.type === 'whitelistipaddress') {
        csvContent = '"IP Address","Range End","Status"\n';
        fileName = 'whitelisted-ips-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.range_end || '')),
            this.escapeCSV(String(row.status || 'Active')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else if (this.type === 'restrictcard') {
        csvContent = '"Card Number","Status"\n';
        fileName = 'restrict-cards-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.status || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else if (this.type === 'restrictemail') {
        csvContent = '"Email","Status"\n';
        fileName = 'restrict-emails-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.status || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else if (this.type === 'restrictdomain') {
        csvContent = '"Domain","Status"\n';
        fileName = 'restrict-domains-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.status || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else if (this.type === 'restrictmobilenumber') {
        csvContent = '"Mobile Number","Status"\n';
        fileName = 'restrict-mobile-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.status || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else if (this.type === 'restrictupi') {
        csvContent = '"UPI Address","Status"\n';
        fileName = 'restrict-upi-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.status || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else if (this.type === 'restrictusercountry') {
        csvContent = '"Country","Status"\n';
        fileName = 'restrict-user-country-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.status || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else if (this.type === 'allowed_currencies') {
        csvContent = '"Currency Code","Currency Name"\n';
        fileName = 'allowed-currencies-export';

        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.currency_name || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else if (this.type === 'restrictissuercountry') {
        csvContent = '"Country","Status"\n';
        fileName = 'restrict-issuer-country-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.status || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      } else {
        // Fallback for any other types
        csvContent = '"Name","Status"\n';
        fileName = 'rules-export';
        
        this.originalDataList.forEach((row) => {
          const cells = [
            this.escapeCSV(String(row.name || '')),
            this.escapeCSV(String(row.status || '')),
          ];
          csvContent += cells.join(',') + '\n';
        });
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);
      const prefix = this.merchantName() ? `${this.merchantName().replace(/\s+/g, '_')}-` : '';
      const finalFileName = `${prefix}${fileName}-${timestamp}.csv`;
      this.downloadCSVFile(csvContent, finalFileName);
      this.logExportActivity(`Exported ${this.type} rules`, this.originalDataList.length, finalFileName);
    } catch (error) {
      console.error('Error downloading rules as CSV:', error);
    }
  }

  /**
   * Escape CSV field values (handle quotes and commas)
   */
  private escapeCSV(value: string): string {
    if (!value) return '""';
    const escaped = value.replace(/"/g, '""');
    return `"${escaped}"`;
  }

  /**
   * Record an export in the admin activity log (fire-and-forget).
   * The page label is stamped onto the request by the AuthInterceptor, so the
   * backend attributes the entry to the page the admin is actually on.
   */
  private logExportActivity(description: string, recordCount: number, fileName: string): void {
    const merchantId = this.id() ?? "";
    this.activityLog.logExport({
      module_name: this.title() || "Merchant Management",
      action_description: description,
      module_id: merchantId,
      merchant_id: merchantId,
      record_count: recordCount,
      file_name: fileName,
    });
  }
}