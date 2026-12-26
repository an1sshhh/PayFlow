import {
  ChangeDetectorRef,
  Component,
  inject,
  OnInit,
  OnDestroy,
  viewChild
} from "@angular/core";

import { VmsCardComponent } from "../shared/components/layout-components/vms-card/vms-card.component";
import { VmsPaginationComponent } from "../shared/components/navigation-components/vms-pagination/vms-pagination.component";
import { VmsButtonComponent } from "../shared/components/forms-components/vms-button/vms-button.component";
import {
  ActionOption,
  TableColumn,
  VmsTableComponent,
} from "../shared/components/data-components/vms-table/vms-table.component";
import {
  FilterList,
  VmsFiltersComponent,
} from "../shared/components/navigation-components/vms-filters/vms-filters.component";
import { ApiService } from "../shared/services/api.service";
import { VmsSearchBarComponent } from "../shared/components/forms-components/vms-search-bar/vms-search-bar.component";
import { AddUserComponent } from "./components/add-user/add-user.component";
import { VmsModalComponent } from "../shared/components/layout-components/vms-modal/vms-modal.component";
import { VmsToastComponent } from "../shared/components/notification-components/vms-toast/vms-toast.component";
import {
  ConfirmationConfig,
  VmsConfirmationDialogComponent,
} from "../shared/components/notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component";
import { BackendService } from "../shared/services/backend.service";
import { SimpleAccessService } from "../shared/services/simpleaccess.service";
import { Subject, takeUntil } from "rxjs";

interface User {
  id: string;
  name: string;
  email: string;
  status: string;
  deleted_at?: string;
  originalData?: any;
}

interface UserApiResponse {
  data: any[] | { items: any[] };
  totalRecords?: number;
  pagination?: {
    currentPage: number;
    limit: number;
    totalPages: number;
    totalItems: number;
  };
}

@Component({
  selector: "app-user-management",
  imports: [
    VmsCardComponent,
    VmsFiltersComponent,
    VmsTableComponent,
    VmsPaginationComponent,
    VmsButtonComponent,
    VmsSearchBarComponent,
    AddUserComponent,
    VmsModalComponent,
    VmsToastComponent,
    VmsConfirmationDialogComponent
],
  templateUrl: "./merchant-user-management.component.html",
  styleUrl: "./merchant-user-management.component.scss",
})
export class MerchantUserManagementComponent implements OnInit, OnDestroy {
  title = "Merchant User Management";
  basicFilterResults: Record<string, any> = {};
  isAddUserModalVisible: boolean = false;
  isEditMode = false;
  editUserData: any = null;
  searchTerm: string = "";
  userId: string = "";
  loading = false;

  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  canExport = false;
  access: any[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  // Toast properties
  showToast: boolean = false;
  toastMessage: string = "";
  toastType: 'success' | 'error' | 'warning' | 'info' = 'info';

  // Delete / restore confirmation (single row or the checked rows)
  showDeleteDialog = false;
  deleting = false;
  pendingAction: 'delete' | 'restore' = 'delete';
  pendingUsers: User[] = [];
  deleteDialogConfig: ConfirmationConfig = this.buildConfirmConfig('delete', []);

  // Checked rows (ids), for bulk delete / restore
  selectedIds = new Set<string>();

  filtermodel: {
    model: string;
    filters: Record<string, unknown>;
    sortby: string;
    page: number;
    pagesize: number;
    sortdirection: number;
    fields: string[];
    xuser?: { rid: string };
  } = {
      model: "merchant_login",
      filters: {},
      sortby: "updatedAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: ["name", "last_name", "rid", "email", "status", "locked", "lockoutEnd"],
    };
  filters: {
    name: string;
    email: string;
    status: boolean | string; // "true" | "false" | "deleted" | ""
    merchant: string;
  } = {
      name: "",
      email: "",
      status: false,
      merchant: "",
    };

  pageSize = 10;
  totalRecords = 0;
  totalPages = 0;
  currentPage = 1;
  private readonly cdr = inject(ChangeDetectorRef);
  allAccessRoles: any = null;
  terminals: any[] = [];
  merchants: any[] = [];
  private readonly apiService = inject(ApiService);
  private readonly backendService = inject(BackendService);
  private readonly simpleAccessService = inject(SimpleAccessService);

  userColumns = [
    { key: "name", label: "Name", width: "150px" },
    { key: "email", label: "Email", width: "200px" },
    { key: "status", label: "Status", width: "100px" },
  ];
  private readonly baseColumns: TableColumn[] = [
    { key: "name", label: "Name", width: "150px" },
    { key: "email", label: "Email", width: "200px" },
    { key: "status", label: "Status", type: 'badge', width: "100px", badgeMapping: { colors: { Deleted: "inactive" } } },
  ];
  private readonly deletedColumns: TableColumn[] = [
    ...this.baseColumns,
    { key: "deleted_at", label: "Deleted On", type: 'date', filterFormat: 'dd MMM, yyyy HH:mm', width: "160px" },
  ];

  /** True while the Status filter is "Deleted". */
  get showingDeleted(): boolean {
    return this.filters.status === "deleted";
  }

  get columns(): TableColumn[] {
    return this.showingDeleted ? this.deletedColumns : this.baseColumns;
  }

  userData: User[] = [];
  get tableOptions(): ActionOption[] {
    const options: ActionOption[] = [];

    if (this.showingDeleted) {
      if (this.canDelete) {
        options.push({ label: "Restore", binding: ["id"], icon: "restore" });
      }
      return options;
    }

    if (this.canEdit) {
      options.push({
        label: "Edit",
        binding: ["id"],
        icon: "edit",
      });
    }

    if (this.canDelete) {
      options.push({
        label: "Delete",
        binding: ["id"],
        icon: "trash",
      });
    }

    return options;
  }
  filterList: FilterList[] = [
    {
      label: "Status",
      key: "status",
      data: [
        { id: 1, itemName: "Active" },
        { id: 2, itemName: "Suspended" },
        { id: 3, itemName: "Deleted" },
      ],
      config: {
        type: "select",
      },
    },
    {
      label: "Merchant",
      key: "merchant",
      data: [],
      config: {
        type: "select",
        enableSearch: true,
      },
    },
  ];

  ngOnInit(): void {
    this.loading = true;

    // Initialize access control
    this.initializeAccessControl();

    this.filtermodel = {
      model: "merchant_login",
      filters: {},
      sortby: "createdAt",
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: ["_id", "name", "last_name", "email", "phone_no", "role", "status", "access", "terminal", "rid", "locked", "lockoutEnd", "is_deleted", "deleted_at"]
    };
    const rid = localStorage.getItem('rid');
    if (rid) {
      this.filtermodel.xuser = { rid: rid };
    }
    // Tokens are now in httpOnly cookies - no need to retrieve or set headers manually
    this.apiService
      .get('/auth/get/merchantAccess/list')
      .subscribe((result: any) => {
        this.allAccessRoles = result;
        this.loading = false;
      });



    this.listMerchants();

    this.filterData();
    this.loadTerminals();
    this.cdr.detectChanges();
  }

  /**
   * Initialize access control permissions for the merchant user management component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService.getData("Masters", "Merchant User Management").pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access) {
        this.access = data.access;

        // Permission names are stored capitalised ('View', 'Edit', 'Delete'), so compare case-insensitively.
        const granted = new Set(this.access.map((a: unknown) => String(a).toLowerCase().trim()));
        const has = (...names: string[]) => names.some(n => granted.has(n));

        this.canView = has('view', 'read', 'write');
        this.canEdit = has('edit', 'write');
        this.canCreate = has('create', 'add', 'write', 'edit');
        this.canDelete = has('delete', 'remove');
        this.canExport = has('export', 'write');

      } else {
        // Set all access to false if no data
        this.canView = false;
        this.canEdit = false;
        this.canCreate = false;
        this.canDelete = false;
        this.canExport = false;
      }
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadTerminals(): void {
    this.loading = true;
    const filterModel = {
      model: "terminals",
      filters: {},
      sortby: "createdAt",
      page: 0,
      pagesize: 100,
      sortdirection: -1,
      fields: ["name", "_id"]
    };
    const rid = localStorage.getItem('rid');
    if (rid) {
      (filterModel as any).xuser = { rid: rid };
    }
    // Tokens are now in httpOnly cookies - no need to retrieve or set headers manually

    this.apiService.post("/base/filter", filterModel).subscribe({
      next: (result: any) => {
        this.terminals = result.data.items?.map((terminal: any) => ({
          id: terminal._id,
          itemName: terminal.name
        })) || [];
        this.loading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Failed to load terminals", err);
        this.terminals = [];
        this.loading = false;
        this.cdr.detectChanges();
      }
    });
  }

  listMerchants(): void {
    this.loading = true;
    const filterModel = {
      model: "merchant",
      filters: {},
      sortby: "createdAt",
      page: 0,
      pagesize: 100,
      sortdirection: -1,
      fields: ["name", "_id"]
    };
    this.backendService.listData(filterModel).subscribe({
      next: (result: any) => {
        const merchantsData = result.data.items?.map((merchant: any) => ({
          id: merchant._id,
          itemName: merchant.name
        })) || [];

        this.merchants = merchantsData;

        const merchantFilterIndex = this.filterList.findIndex(filter => filter.key === 'merchant');
        if (merchantFilterIndex !== -1) {
          this.filterList[merchantFilterIndex].data = merchantsData;
        }
        this.loading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error("Failed to load merchants", err);
        this.merchants = [];
        this.loading = false;
        this.cdr.detectChanges();
      }
    });

  }

  onApplyFilter(event: {
    status?: { id: number; itemName: string } | null;
    merchant?: { id: string; itemName: string } | null;
    value?: string;
  }) {
    this.filtermodel.page = 0;
    this.currentPage = 1;

    // Handle status filter (including reset to null/undefined)
    if (event.status && event.status.id !== undefined && event.status.id !== null) {  //NOSONAR
      const statusByName: Record<string, string> = { Active: "true", Suspended: "false", Deleted: "deleted" };
      this.filters.status = statusByName[event.status.itemName] ?? "";
    } else {
      this.filters.status = "";
    }

    // Handle merchant filter (including reset to null/undefined)
    if (event.merchant?.id) {
      this.filters.merchant = event.merchant.id;
    } else {
      this.filters.merchant = "";
    }
    this.filterData();
  }


  filterData() {
    this.loading = true;
    this.filtermodel.filters = {};
    if (this.filters.name) {
      this.filtermodel.filters["name"] = "/" + this.filters.name + "/";
    }
    if (this.filters.email) {
      this.filtermodel.filters["email"] = this.filters.email;
    }
    if (this.showingDeleted) {
      // The server hides deleted users unless is_deleted is asked for explicitly.
      this.filtermodel.filters["is_deleted"] = true;
    } else if (this.filters.status) {
      this.filtermodel.filters["status"] = this.filters.status == "true";
    }
    if (this.filters.merchant) {
      this.filtermodel.filters["rid"] = this.filters.merchant;
    }

    this.apiService
      .post<UserApiResponse>("/base/filter", this.filtermodel)
      .subscribe({
        next: (res) => {

          // Handle new API response structure like merchant component
          if (res && (res as any).status && (res as any).data && (res as any).pagination) {
            const responseData = (res as any).data.items || [];
            this.userData = responseData.map((user: any) => this.toRow(user));
            this.totalRecords = (res as any).pagination.totalItems || 0;
            this.totalPages = (res as any).pagination.totalPages || 0;
            this.currentPage = (res as any).pagination.currentPage || 1;
          } else {
            // Handle old API response structure
            const items: any[] = Array.isArray(res.data)
              ? res.data
              : (res.data && (res.data as any).items) || [];

            this.userData = items.map((user: any) => this.toRow(user));
            this.totalRecords = (res.data as any)?.totalRecords ?? this.userData.length;
            this.totalPages = Math.ceil(this.totalRecords / this.filtermodel.pagesize);
            this.currentPage = this.filtermodel.page + 1;
          }

          this.clearSelection();
          this.loading = false;
          this.cdr.detectChanges();
        },
        error: (err: unknown) => {
          console.error("Error fetching data", err);
          this.loading = false;
          this.cdr.detectChanges();
        }
      });
  }

  onPageChange(event: { page: number; pageSize: number }) {
    this.filtermodel.page = event.page; // Use page directly like merchant component
    this.filtermodel.pagesize = event.pageSize;
    this.currentPage = event.page;
    this.filterData();
  }

  onNameSearch(term: string) {
    this.filters.name = term;
    this.filtermodel.filters = { ...this.filters };
    this.filtermodel.page = 0;
    this.currentPage = 1;
    this.filterData();
    this.cdr.detectChanges();
  }

  onEmailSearch(term: string) {
    this.filters.email = term;
    this.filtermodel.filters = { ...this.filters };
    this.filtermodel.page = 0;
    this.currentPage = 1;
    this.filterData();
    this.cdr.detectChanges();
  }

  reset_filters(): void {
    // Clear all filter values
    this.filters = {
      name: "",
      email: "",
      status: false,
      merchant: ""
    };

    // Reset pagination
    this.filtermodel.page = 0;
    this.currentPage = 1;

    // Reset the vms-filters component UI
    const vmsFiltersComponent = this.vmsFiltersComponent();
    if (vmsFiltersComponent) {
      vmsFiltersComponent.resetFilters();
    }

    // Force change detection
    this.cdr.detectChanges();

    // Refresh data with cleared filters
    this.filterData();
  }

  readonly addUserModalRef = viewChild<AddUserComponent>('addUserModalRef');
  readonly vmsFiltersComponent = viewChild(VmsFiltersComponent);

  closeAddUserModal() {
    // Clear the form in the child component if it exists
    const addUserModalRef = this.addUserModalRef();
    if (addUserModalRef) {
      addUserModalRef.resetForm();
    }
    this.isAddUserModalVisible = false;
    // Reset the edit mode and user data when closing modal
    this.isEditMode = false;
    this.editUserData = null;
  }

  onUserAdded($event: any) {
    const successMessage = $event || 'User operation completed successfully!';
    this.showSuccessToast(successMessage);
    this.isEditMode = false;
    this.editUserData = null;
    this.isAddUserModalVisible = false;
    this.cdr.detectChanges();
    this.filterData();
  }

  onUserError(errorMessage: string) {
    this.isEditMode = false;
    this.editUserData = null;
    this.isAddUserModalVisible = false;
    this.showErrorToast(errorMessage);
    this.cdr.detectChanges();
    this.filterData();
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  addUser(event: Event) {
    // Check create access before allowing user creation
    if (!this.canCreate) {
      this.showErrorToast('You do not have permission to create new users. Please contact your administrator for access.');
      return;
    }

    this.isEditMode = false;
    this.editUserData = null;
    this.isAddUserModalVisible = true;
  }

  onActionClicked(event: { option: ActionOption; row: User }) {
    const label = event?.option?.label;
    if (label === "Delete") {
      this.confirmAction('delete', [event.row]);
      return;
    }
    if (label === "Restore") {
      this.confirmAction('restore', [event.row]);
      return;
    }
    this.onEdit(event);
  }

  onEdit(event: { row: User }) {
    // Check edit access before allowing user editing
    if (!this.canEdit) {
      this.showErrorToast('You do not have permission to edit users. Please contact your administrator for access.');
      return;
    }

    this.isEditMode = true;
    this.editUserData = event.row.originalData;
    this.isAddUserModalVisible = true;
  }

  private toRow(user: any): User {
    let status: string;
    if (user?.is_deleted === true) status = "Deleted";
    else if (user?.status === true || user?.status === "Active") status = "Active";
    else if (user?.status === false || user?.status === "Suspended") status = "Suspended";
    else status = String(user?.status ?? "");
    return {
      id: user._id ?? user.id,
      name: user.name ?? "",
      email: user.email ?? "",
      status,
      deleted_at: user.deleted_at,
      originalData: user,
    };
  }

  // ----- Row selection (bulk delete / restore) -----

  readonly tableRef = viewChild(VmsTableComponent);

  get selectedCount(): number {
    return this.selectedIds.size;
  }

  onRowSelected(event: { row: any; selected: boolean }): void {
    const id = String(event.row?.id ?? "");
    if (!id) return;
    if (event.selected) this.selectedIds.add(id);
    else this.selectedIds.delete(id);
  }

  onAllRowsSelected(event: { selected: boolean }): void {
    this.selectedIds = new Set(event.selected ? this.userData.map(u => String(u.id)) : []);
  }

  private clearSelection(): void {
    this.selectedIds = new Set();
    this.tableRef()?.selectedRows.clear();
  }

  bulkAction(): void {
    const users = this.userData.filter(u => this.selectedIds.has(String(u.id)));
    if (!users.length) return;
    this.confirmAction(this.showingDeleted ? 'restore' : 'delete', users);
  }

  // ----- Delete / restore with Yes/No confirmation -----

  private confirmAction(action: 'delete' | 'restore', users: User[]): void {
    if (!this.canDelete) {
      this.showErrorToast(`You do not have permission to ${action} users. Please contact your administrator for access.`);
      return;
    }
    this.pendingAction = action;
    this.pendingUsers = users;
    this.deleteDialogConfig = this.buildConfirmConfig(action, users);
    this.showDeleteDialog = true;
    this.cdr.detectChanges();
  }

  onDeleteConfirmed(): void {
    const ids = this.pendingUsers.map(u => String(u.id)).filter(Boolean);
    if (!ids.length || this.deleting) {
      return;
    }
    const action = this.pendingAction;
    const url = action === 'delete' ? "/base/merchant-user/delete" : "/base/merchant-user/restore";

    this.deleting = true;
    this.apiService.post<any>(url, { ids }).subscribe({
      next: (res: any) => {
        this.deleting = false;
        this.closeDeleteDialog();
        if (res?.status === false) {
          this.showErrorToast(res?.message || `Failed to ${action} user(s).`);
          return;
        }
        this.showSuccessToast(res?.message || (action === 'delete' ? 'User(s) deleted successfully.' : 'User(s) restored successfully.'));
        // Step back a page if every row on the current page was removed.
        if (ids.length >= this.userData.length && this.filtermodel.page > 0) {
          this.filtermodel.page -= 1;
        }
        this.filterData();
      },
      error: (err: any) => {
        console.error(`Error during ${action}`, err);
        this.deleting = false;
        this.closeDeleteDialog();
        this.showErrorToast(err?.error?.message || err?.message || `Failed to ${action} user(s).`);
      },
    });
  }

  onDeleteCancelled(): void {
    this.pendingUsers = [];
  }

  private closeDeleteDialog(): void {
    this.showDeleteDialog = false;
    this.pendingUsers = [];
    this.cdr.detectChanges();
  }

  private buildConfirmConfig(action: 'delete' | 'restore', users: User[]): ConfirmationConfig {
    const who = users.length === 1
      ? `"${users[0].name || users[0].email}"`
      : `${users.length} users`;
    const isDelete = action === 'delete';
    return {
      title: isDelete ? (users.length > 1 ? "Delete Users" : "Delete User") : (users.length > 1 ? "Restore Users" : "Restore User"),
      message: isDelete
        ? `Are you sure you want to delete ${who}? They will no longer be able to sign in.`
        : `Are you sure you want to restore ${who}? They will be able to sign in again with their previous status.`,
      confirmText: "Yes",
      cancelText: "No",
      type: isDelete ? "warning" : "info",
      showIcon: true,
      preventClose: false,
    };
  }

  // Check if user has any table actions available
  get hasTableActions(): boolean {
    return this.tableOptions.length > 0;
  }
}
