import { ChangeDetectorRef, Component, inject, OnInit } from "@angular/core";
import { VmsCardComponent } from "../shared/components/layout-components/vms-card/vms-card.component";
import { VmsButtonComponent } from "../shared/components/forms-components/vms-button/vms-button.component";
import {
  ActionOption,
  TableColumn,
  VmsTableComponent,
} from "../shared/components/data-components/vms-table/vms-table.component";
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsModalComponent } from "../shared/components/layout-components/vms-modal/vms-modal.component";
import { ApiService } from "../shared/services/api.service";
import { AddKycConfigComponent } from "./add-kyc-config/add-kyc-config.component";
import { VmsToastComponent } from "../shared/components/notification-components/vms-toast/vms-toast.component";

import { SimpleAccessService } from "../shared/services/simpleaccess.service";
import { Subject, takeUntil } from "rxjs";

interface KycRule {
  id: string;
  businessType: string;
  totaldocuments: number;
}

// Added: explicit types for API response and items to remove any
interface ApiItem {
  _id: string;
  business_type: string;
  document_data?: unknown[];
}

interface KycFilterResponse {
  data: { items: ApiItem[] };
  pagination: { totalItems: number; totalPages: number; currentPage: number };
}

@Component({
  selector: "app-kyc-configuration",
  imports: [
    VmsCardComponent,
    VmsButtonComponent,
    VmsTableComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    AddKycConfigComponent,
    VmsToastComponent
],
  templateUrl: "./kyc-configuration.component.html",
  styleUrl: "./kyc-configuration.component.scss",
})
export class KycConfigurationComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);
  id = "";
  editId: string | undefined = undefined;
  currentPage = 1;
  totalRecords = 0;
  totalPages = 10;
  isOpen = false;

  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  filtermodel: {
    model: string;
    filters: "";
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    fields: string[];
    populate?: string[];
  } = {
      model: "document",
      filters: "",
      sortby: "updatedAt",
      page: 1,
      pagesize: 10,
      sortdirection: -1,
      fields: ["business_type", "document_data"],
      populate: ["business_type"]  // Request to populate business_type
    };
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess = false;
  
  // Store business types for mapping
  private readonly businessTypesMap = new Map<string, string>();

  ngOnInit(): void {
    this.filtermodel = {
      model: "document",
      filters: "",
      sortby: "updatedAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: ["business_type", "document_data"],
      populate: ["business_type"]  // Request to populate business_type
    };
    this.loadBusinessTypes();
    this.loadKycRules();
    this.simpleAccessService.getData("Configurations", "KYC Configuration").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  columns: TableColumn[] = [
    { key: "id", label: "ID" },
    { key: "businessType", label: "Business Type" },
    { key: "totaldocuments", label: "NO of Documents" },
  ];

  data: KycRule[] = [];
  options: ActionOption[] = [
    {
      label: "Edit",
      binding: ["id"],
      icon: "edit",
    },
  ];

  edit(event: { row: { id: string } }) {
    this.editId = event.row.id;
    this.isOpen = true;
  }

  addKycRule() {
    this.editId = undefined; // Set to undefined for add mode
    this.isOpen = true;
    this.cdr.detectChanges(); // Force change detection
  }

  loadBusinessTypes() {
    const businessTypeFilter = {
      model: "businesstypes",
      filters: {},
      sortby: "name",
      page: 0,
      pagesize: 1000, // Get all business types
      sortdirection: 1,
      fields: ["_id", "name", "code"]
    };
    
    this.apiService.post("/base/filter", businessTypeFilter).subscribe({
      next: (res: any) => {
        if (res?.data?.items) {
          // Create a map of _id -> name for quick lookup
          res.data.items.forEach((item: any) => {
            this.businessTypesMap.set(item._id, item.name);
          });
          // Reload KYC rules with updated map
          this.cdr.detectChanges();
        }
      },
      error: (err) => {
        console.error("Error loading business types:", err);
      }
    });
  }

  loadKycRules() {
    this.apiService.post("/base/filter", this.filtermodel).subscribe({
      next: (res: any) => {
        if (res) {
          const transformedData = res.data.items.map((item: any) => {
            let businessTypeName = item.business_type;
            
            // Check if business_type is populated (object) with name
            if (typeof item.business_type === 'object' && item.business_type?.name) {
              businessTypeName = item.business_type.name;
            }
            // Otherwise, try to get name from our map
            else if (typeof item.business_type === 'string' && this.businessTypesMap.has(item.business_type)) {
              businessTypeName = this.businessTypesMap.get(item.business_type) || item.business_type;
            }
            
            return {
              id: item._id,
              businessType: businessTypeName,
              totaldocuments: item.document_data ? item.document_data.length : 0,
            };
          });
          this.data = transformedData;
          this.totalRecords = res.pagination.totalItems;
          this.totalPages = res.pagination.totalPages;
          // Backend uses 1-based indexing, UI also uses 1-based
          this.currentPage = this.filtermodel.page || 1;
          this.cdr.detectChanges();
        }
      },
      error: (err) => {
        console.error("Error fetching KYC Rules data:", err);
      },
    });
  }

  onPageChange(event: { page: number; pageSize: number }) {
    // Both UI and backend use 1-based indexing
    this.currentPage = event.page;
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.loadKycRules();
  }
  closeModal() {
    this.isOpen = false;
    this.showToast = false; // Hide toast when modal closes
    this.editId = undefined; // Clear editId when closing
    this.cdr.detectChanges();
    this.loadKycRules();
  }

  onSaveResult(event: { status: boolean; message: string }) {
    if (event.status) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }
  }

  // Local toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }
}


