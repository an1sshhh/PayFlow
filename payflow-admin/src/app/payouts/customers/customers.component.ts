import { Component, inject, OnInit, ChangeDetectorRef, OnDestroy, viewChild } from "@angular/core";


import { ApiService } from "../../shared/services/api.service";
import { environment } from "../../../environments/environment";
import { VmsButtonComponent } from "../../shared/components/forms-components/vms-button/vms-button.component";
import {
  ActionOption,
  TableColumn,
  VmsTableComponent,
} from "../../shared/components/data-components/vms-table/vms-table.component";
import {
  FilterList,
} from "../../shared/components/navigation-components/vms-filters/vms-filters.component";
import { Router } from "@angular/router";
import { VmsPaginationComponent } from "../../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsModalComponent } from "../../shared/components/layout-components/vms-modal/vms-modal.component";
import { VmsToastComponent } from "../../shared/components/notification-components/vms-toast/vms-toast.component";
import { EditCustomersComponent } from "./components/edit-customers/edit-customers.component";
import { SimpleAccessService } from "../../shared/services/simpleaccess.service";
import { Subject, takeUntil } from "rxjs";
import { VmsSpinnerComponent } from "../../shared/components/ui-components/vms-spinner/vms-spinner.component";


interface Customer {
  id: string; // Changed from _id to id to match TableRow
  _id: string;
  customerName: string;
  email: string;
  phone: string;
  accountNumber: string;
  balance: number;
  status: boolean | string;
  kycStatus: string;
  created_at: string | null;
  updated_at: string | null;
}

@Component({
  selector: 'app-customers',
  standalone: true,
  imports: [
    VmsButtonComponent,
    VmsTableComponent,
    VmsPaginationComponent,
    VmsModalComponent,
    VmsToastComponent,
    EditCustomersComponent,
    VmsSpinnerComponent
],
  templateUrl: './customers.component.html',
  styleUrl: './customers.component.scss'
})
export class CustomersComponent implements OnInit, OnDestroy { //NOSONAR
  readonly editCustomersComponent = viewChild.required<EditCustomersComponent>('editCustomersRef');

  filtermodel: {
    model: string;
    filters: Record<string, string | boolean | unknown>; // NOSONAR
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    search: string;
    fields: string[];
  } = {
      model: "merchant_customer",
      filters: {},
      sortby: "createdAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      search: "",
      fields: [],
    };


  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);


  API_URL = environment.apiUrl;

  customers: Customer[] = [];
  allCustomers: Customer[] = [];
  isLoading = false;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;

  isModalOpen = false;
  isEditMode = false;
  selectedCustomerId?: string;
  selectedCustomer?: Customer;
  modalProcessing = false;

  // Toast properties - following KYC configuration pattern
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  columns: TableColumn[] = [
    { key: "first_name", label: "NAME" },
    { key: "email", label: "EMAIL" },
    { key: "mobile_no", label: "PHONE" },
    { key: "createdAt", label: "REG DATE" },
  ];

  tableOptions: ActionOption[] = [
    {
      label: "Edit",
      binding: ["id"],
      icon: "edit",
    },
  ];

  filterList: FilterList[] = [];
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  addAccess: boolean = false;
  ngOnInit(): void {
    this.simpleAccessService.getData("Payouts", "Customer").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Add")) {
        this.addAccess = true;
      }
    });
    this.filterdata();
  }
  ngOnDestroy(): void {
    // Clean up modal state on component destroy
    this.resetModalState();
  }
  private resetModalState(): void {
    this.isModalOpen = false;
    this.selectedCustomerId = undefined;
    this.selectedCustomer = undefined;
    this.isEditMode = false;
    this.modalProcessing = false;
  }


  onTableAction(event: any): void {
    if (event.option.label === 'Edit') {
      this.openEditModal(event.row);
    }
  }

  // Open modal for editing
  openEditModal(customer: any): void {
    // Set modal state first
    this.isEditMode = true;
    this.isModalOpen = true;
    this.modalProcessing = false;

    // Set customer data after a brief delay to ensure modal and child component are initialized
    setTimeout(() => {
      this.selectedCustomerId = customer._id ?? customer.id;
      this.selectedCustomer = { ...customer };
      this.cdr.detectChanges();
    }, 50);
  }

  // Open modal for creating
  navigateToCreate(): void {
    // Simple direct assignment without complex state management
    this.selectedCustomerId = undefined;
    this.selectedCustomer = undefined;
    this.isEditMode = false;
    this.isModalOpen = true;
    this.modalProcessing = false;

    // Reset the child component when opening modal
    setTimeout(() => {
      const editCustomersComponent = this.editCustomersComponent();
      if (editCustomersComponent) {
        editCustomersComponent.resetFormData();
      }
    }, 0);

    this.cdr.detectChanges();
  }

  // Close modal
  closeModal(): void {
    this.isModalOpen = false;
    this.selectedCustomerId = undefined;
    this.selectedCustomer = undefined;
    this.isEditMode = false;
    this.modalProcessing = false;

    // Clear the child component data when modal closes
    const editCustomersComponent = this.editCustomersComponent();
    if (editCustomersComponent) {
      editCustomersComponent.resetFormData();
    }

    // Force change detection to ensure UI updates
    this.cdr.detectChanges();
  }
  // Handle save from modal
  onCustomerSave(customer: any): void {

    this.showSuccessToast("Customer saved successfully");
    this.closeModal();

    // Refresh data after modal is closed
    setTimeout(() => {
      this.filterdata();
    }, 500);

    // Ensure the form is cleared after successful save
    setTimeout(() => {
      const editCustomersComponent = this.editCustomersComponent();
      if (editCustomersComponent) {
        editCustomersComponent.resetFormData();
      }
    }, 100);
  }

  // Toast methods - following KYC configuration pattern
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

  filterdata() {
    this.isLoading = true;
    this.filtermodel.filters = {};


    this.ApiService.post(
      this.API_URL + "/base/filter",
      this.filtermodel
    ).subscribe({
      next: (res: any) => {
        console.log('API response:', res);
        // Handle new API response structure
        if (res.status && res.data && res.pagination) {
          const responseData = res.data.items ?? [];
          this.allCustomers = responseData.map((item: Customer) => ({
            ...item,
            id: item._id, // Map _id to id for the table
            status: item.status ? "Active" : "Inactive",
          }));
          this.customers = [...this.allCustomers];
          this.totalRecords = res.pagination.totalItems ?? 0;
          this.totalPages = res.pagination.totalPages ?? 0;
          this.currentPage = res.pagination.currentPage ?? 1;
        } else {
          // Handle error or empty response
          this.allCustomers = [];
          this.customers = [];
          this.totalRecords = 0;
          this.totalPages = 0;
          this.currentPage = 1;
        }
      },
      error: (err) => {
        console.error("Error loading customers:", err);
        this.showErrorToast("Failed to load customers");
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }




  onPageChange(event: { page: number, pageSize: number }) {
    console.log('Page change event received:', event);
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page;
    console.log('Updated filtermodel:', this.filtermodel);
    this.filterdata();
    this.cdr.detectChanges();
  }

}

