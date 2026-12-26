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
  VmsTableComponent,
  TableColumn,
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

import { SimpleAccessService } from "../shared/services/simpleaccess.service";
import { Subject, takeUntil } from "rxjs";

interface User {
  id: string;
  name: string;
  email: string;
  status: string;
  deleted_at?: string;
}

interface UserApiResponse {
  data: any[] | { items: any[] };
  totalRecords?: number;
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
  templateUrl: "./user-management.component.html",
  styleUrl: "./user-management.component.scss",
})
export class UserManagementComponent implements OnInit, OnDestroy {
  readonly addUserComponent = viewChild.required<AddUserComponent>('addUserComponent');
  readonly vmsFilters = viewChild(VmsFiltersComponent);
  readonly nameSearchBar = viewChild('nameSearch', { read: VmsSearchBarComponent });
  readonly emailSearchBar = viewChild('emailSearch', { read: VmsSearchBarComponent });
  readonly tableRef = viewChild(VmsTableComponent);
  
  title = "User Management";

  // Access control properties
  canEdit = false;
  canView = false;
  canCreate = false;
  canDelete = false;
  componentTitle = "Masters-User Management"; // This should match the component title in your access control system
  access: any[] = []; // Store the access array directly from SimpleAccessService

  private readonly destroy$ = new Subject<void>();

  basicFilterResults: Record<string, any> = {};
  isAddUserModalVisible: boolean = false;
  isEditMode = false;
  editUserData: any = null;
  searchTerm: string = "";
  userId: string = "";

  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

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
  } = {
    model: "user_management",
    filters: {},
    sortby: "updatedAt",
    page: 1,
    pagesize: 10,
    sortdirection: -1,
    fields: ["name", "email", "status"],
  };
  filters: {
    name: string;
    email: string;
    status: boolean | string;
  } = {
    name: "",
    email: "",
    status: false,
  };

  pageSize = 10;
  totalRecords = 0;
  currentPage = 1;
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);

  private readonly baseColumns: TableColumn[] = [
    { key: "name", label: "Name", width: "150px" },
    { key: "email", label: "Email", width: "200px" },
    {
      key: "status",
      label: "Status",
      width: "100px",
      type: "badge",
      badgeMapping: {
        colors: {
          Active: "green",
          Suspended: "red",
          Deleted: "inactive",
        },
      },
    },
  ];
  private readonly deletedColumns: TableColumn[] = [
    ...this.baseColumns,
    { key: "deleted_at", label: "Deleted On", type: "date", filterFormat: "dd MMM, yyyy HH:mm", width: "160px" },
  ];

  /** True while the Status filter is "Deleted". */
  get showingDeleted(): boolean {
    return this.filters.status === "deleted";
  }

  get userColumns(): TableColumn[] {
    return this.showingDeleted ? this.deletedColumns : this.baseColumns;
  }

  isLoading = true;
  userData: User[] = [];

  get options(): ActionOption[] {
    if (this.showingDeleted) {
      return this.canDelete ? [{ label: "Restore", binding: ["id"], icon: "restore" }] : [];
    }
    const options: ActionOption[] = [{ label: "Edit", binding: ["id"], icon: "edit" }];
    if (this.canDelete) {
      options.push({ label: "Delete", binding: ["id"], icon: "trash" });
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
  ];

  ngOnInit(): void {
    this.initializeAccessControl();

    this.filtermodel = {
      model: "user_management",
      filters: {},
      sortby: "updatedAt",
      page: 1,
      pagesize: 10,
      sortdirection: -1,
      fields: ["name", "email", "status", "is_deleted", "deleted_at"],
    };
    this.filterData();
  }

  /**
   * Initialize access control permissions for the user management component
   */
  private initializeAccessControl(): void {
    this.simpleAccessService
      .getData("Masters", "User Management")
      .pipe(takeUntil(this.destroy$))
      .subscribe((data) => {
        if (data?.access) {
          this.access = data.access;

          // Permission names are stored capitalised ('View', 'Edit', 'Delete'), so compare case-insensitively.
          const granted = new Set(this.access.map((a: unknown) => String(a).toLowerCase().trim()));
          const has = (...names: string[]) => names.some((n) => granted.has(n));

          this.canView = has("view", "read", "write");
          this.canEdit = has("edit", "write");
          this.canCreate = has("create", "add", "write", "edit");
          this.canDelete = has("delete", "remove");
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
  }

  onApplyFilter(event: {
    status?: { id: number; itemName: string };
    value?: string;
  }) {
    this.isLoading = true;
    this.filtermodel.page = 1;
    if (event.status) {
      const statusByName: Record<string, string> = { Active: "true", Suspended: "false", Deleted: "deleted" };
      this.filters.status = statusByName[event.status.itemName] ?? "";
    } else {
      this.filters.status = "";
    }
    this.filterData();
  }

  filterData() {
    this.filtermodel.filters = {};
    if (this.filters.name) {
      this.filtermodel.filters["name"] = "/" + this.filters.name + "/";
    }
    if (this.filters.email) {
      this.filtermodel.filters["email"] = "/" + this.filters.email + "/";
    }
    if (this.showingDeleted) {
      // The server hides deleted users unless is_deleted is asked for explicitly.
      this.filtermodel.filters["is_deleted"] = true;
    } else if (this.filters.status) {
      this.filtermodel.filters["status"] = this.filters.status == "true";
    }

    this.apiService
      .post<UserApiResponse>("/base/filter", this.filtermodel)
      .subscribe({
        next: (res: any) => {
          this.isLoading = false;
          const items: any[] = Array.isArray(res.data)
            ? res.data
            : (res.data && (res.data as any).items) || []; // NOSONAR

          this.userData = items.map((user: any) => ({
            id: user._id ?? user.id,
            name: user.name ?? "",
            email: user.email ?? "",
            status: user?.is_deleted === true ? "Deleted" : this.getUserStatus(user["status"]),
            deleted_at: user.deleted_at,
          }));
          this.clearSelection();
          this.totalRecords = res.pagination?.totalItems || this.totalRecords;
          this.currentPage = res.pagination?.currentPage || this.currentPage;
          this.pageSize = res.pagination?.pageSize || this.pageSize;

          this.cdr.markForCheck();
          this.cdr.detectChanges();
        },
        error: (err: unknown) => {
          console.error("Error fetching data", err);
          this.cdr.detectChanges();
        },
      });
  }

  onPageChange(event: { page: number; pageSize: number }) {
    this.filtermodel.page = event.page;
    this.filtermodel.pagesize = event.pageSize;
    this.filterData();
  }

  onNameSearch(term: string) {
    this.filters.name = term;
    this.filtermodel.filters = { ...this.filters };
    this.filtermodel.page = 1;
    this.filterData();
    this.cdr.detectChanges();
  }

  onEmailSearch(term: string) {
    this.filters.email = term;
    this.filtermodel.filters = { ...this.filters };
    this.filtermodel.page = 1;
    this.filterData();
    this.cdr.detectChanges();
  }

  resetFilters() {
    this.filters.name = "";
    this.filters.email = "";
    this.filters.status = false;
    this.filtermodel.filters = {};
    this.filtermodel.page = 1;
    this.filtermodel.pagesize = 10;

    this.vmsFilters()?.resetFilters();
    this.nameSearchBar()?.clearSearch();
    this.emailSearchBar()?.clearSearch();

    this.filterData();
  }

  closeAddUserModal() {
    this.isAddUserModalVisible = false;
    this.isEditMode = false;
    this.editUserData = null;
    
    // Reset the form data in the add-user component
    const addUserComponent = this.addUserComponent();
    if (addUserComponent) {
      addUserComponent.resetForm();
    }
  }
  onUserAdded(event: any) {
    this.isEditMode = false;
    this.editUserData = null;
    this.isAddUserModalVisible = false;

    if (event.status) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }

    this.filterData(); // Refresh user list after add/edit
  }

  addUser(event: Event) {
    // Check create access before allowing new user creation
    if (!this.canCreate) {
      this.showErrorToast(
        "You do not have permission to create new users. Please contact your administrator for access."
      );
      return;
    }
    // Reset edit mode and clear any previous data
    this.isEditMode = false;
    this.editUserData = null;
    this.isAddUserModalVisible = true;
    this.cdr.detectChanges();
  }
  onActionClicked(event: { option: ActionOption; row: User }) {
    const label = event?.option?.label;
    if (label === "Delete") {
      this.confirmAction("delete", [event.row]);
      return;
    }
    if (label === "Restore") {
      this.confirmAction("restore", [event.row]);
      return;
    }
    this.onEdit(event);
  }

  onEdit(event: { row: User }) {
    // Check edit access before allowing user editing
    if (!this.canEdit) {
      this.showErrorToast(
        "You do not have permission to edit users. Please contact your administrator for access."
      );
      return;
    }
    this.isEditMode = true;
    this.editUserData = event.row;
    this.isAddUserModalVisible = true;
  }

  // ----- Row selection (bulk delete / restore) -----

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
    this.selectedIds = new Set(event.selected ? this.userData.map((u) => String(u.id)) : []);
  }

  private clearSelection(): void {
    this.selectedIds = new Set();
    this.tableRef()?.selectedRows.clear();
  }

  bulkAction(): void {
    const users = this.userData.filter((u) => this.selectedIds.has(String(u.id)));
    if (!users.length) return;
    this.confirmAction(this.showingDeleted ? "restore" : "delete", users);
  }

  // ----- Delete / restore with Yes/No confirmation -----

  private confirmAction(action: "delete" | "restore", users: User[]): void {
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
    const ids = this.pendingUsers.map((u) => String(u.id)).filter(Boolean);
    if (!ids.length || this.deleting) {
      return;
    }
    const action = this.pendingAction;
    const url = action === "delete" ? "/base/admin-user/delete" : "/base/admin-user/restore";

    this.deleting = true;
    this.apiService.post<any>(url, { ids }).subscribe({
      next: (res: any) => {
        this.deleting = false;
        this.closeDeleteDialog();
        if (res?.status === false) {
          this.showErrorToast(res?.message || `Failed to ${action} user(s).`);
          return;
        }
        this.showSuccessToast(res?.message || (action === "delete" ? "User(s) deleted successfully." : "User(s) restored successfully."));
        // Step back a page if every row on the current page was removed (pages start at 1 here).
        if (ids.length >= this.userData.length && this.filtermodel.page > 1) {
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

  private buildConfirmConfig(action: "delete" | "restore", users: User[]): ConfirmationConfig {
    const who = users.length === 1 ? `"${users[0].name || users[0].email}"` : `${users.length} users`;
    const plural = users.length > 1;
    const isDelete = action === "delete";
    return {
      title: isDelete ? (plural ? "Delete Users" : "Delete User") : (plural ? "Restore Users" : "Restore User"),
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

  /**
   * Determines the user status string based on the status value
   * @param status - The status value from the API (boolean, string, or other)
   * @returns A standardized status string: "Active", "Suspended", or the original value
   */
  private getUserStatus(status: any): string {
    if (status === true || status === "Active") {
      return "Active";
    }
    
    if (status === false || status === "Suspended") {
      return "Suspended";
    }
    
    return String(status ?? "");
  }
}
