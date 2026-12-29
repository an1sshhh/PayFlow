import { Component, ChangeDetectorRef, inject, OnInit } from '@angular/core';

import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';

import {
  PfButtonComponent, PfCheckboxComponent, PfConfirmationDialogComponent, PfInputComponent, PfModalComponent, PfPaginationComponent, PfSelectComponent, PfTableComponent, PfToastComponent, type ActionOption, type ConfirmationConfig, type TableColumn, type TableRow,
  PfFilterPillsComponent, type PfPillFilter, type PfPillChoice,
} from '../ui';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

interface StatusOption {
  id: string;
  name: string;
}

interface RoleFilters {
  name: string;
  desc: string;
  status: PfPillChoice;
}

interface FilterModel {
  model: string;
  filters: any;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
}

interface RoleData {
  _id: string;
  name: string;
  desc: string;
  access: any[];
  status: boolean | StatusOption;
}

@Component({
  selector: 'app-role-management',
  imports: [FormsModule, NgTemplateOutlet, PfFilterPillsComponent, PfTableComponent, PfPaginationComponent, PfButtonComponent, PfModalComponent, PfToastComponent, PfCheckboxComponent, PfConfirmationDialogComponent, PfInputComponent, PfSelectComponent],
  templateUrl: './role-management.component.html',
  styleUrls: ['./role-management.component.scss']
})
export class RoleManagementComponent implements OnInit {
  // Table data
  items: TableRow[] = [];
  readonly columns: TableColumn[] = [
    { key: 'name', label: 'Role name', card: 'title' },
    { key: 'desc', label: 'Description', card: 'summary' },
    { key: 'status', label: 'Status', type: 'badge' }
  ];
  readonly tableOptions: ActionOption[] = [{ label: 'Edit', icon: 'edit' }, { label: 'Delete', icon: 'delete' }];
  readonly statusOptions = [{ id: 'true', itemName: 'Active' }, { id: 'false', itemName: 'Suspended' }];
  readonly filterFields: PfPillFilter[] = [
    { key: 'name', label: 'Name', placeholder: 'Role name' },
    { key: 'status', label: 'Status', options: this.statusOptions }
  ];
  isLoading = false;

  // Pagination - following self-ledger pattern
  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  // Filtering
  filtermodel: FilterModel = this.getDefaultFilterModel();
  filters: RoleFilters = {
    name: '',
    desc: '',
    status: ''
  };

  //toster
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Modal state
  isEditModalOpen = false;
  isEdit = false;

  // The role waiting for the answer to "Delete role?"
  roleToDelete: TableRow | null = null;
  deleteConfig: ConfirmationConfig = {};

  // Role data
  selectedRoleId: string | null = null;
  selectedRoleData: TableRow | null = null;
  role: RoleData = this.getEmptyRole();
  roleDataNew: any = [];
  allAccessSelected = false;

  private readonly ApiService = inject(ApiService);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  constructor(private readonly cd: ChangeDetectorRef) { }

  ngOnInit(): void {
    this.isLoading = true;
    this.fetchRoleData();
    this.simpleAccessService.getData("Masters", "Role Management").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cd.detectChanges();
    });
  }

  private getDefaultFilterModel(): FilterModel {
    return {
      model: 'role',
      filters: {},
      sortby: 'updatedAt',
      page: 0,
      pagesize: 10,
      sortdirection: -1,
      fields: ['name', 'desc', 'status']
    };
  }

  private getEmptyRole(): RoleData {
    return {
      _id: '',
      name: '',
      desc: '',
      access: [],
      status: { id: 'true', name: 'Active' }
    };
  }

  fetchRoleData(): void {
    this.buildFilterModel();
    const API_URL = '/base/filter';

    // Sync filtermodel with paginator - convert to 0-based for API
    this.filtermodel.page = this.paginator.page;
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.ApiService.post(API_URL, this.filtermodel).subscribe({
      next: (response: any) => {
        this.handleRoleDataResponse(response);
      },
      error: (error: any) => {
        this.handleRoleDataError(error);
      }
    });
  }

  private handleRoleDataResponse(response: any): void {
    const rawItems = response.data?.items || response.items || [];
    this.items = rawItems.map((item: any) => ({
      ...item,
      id: item._id || '',
      status: item.status === true ? 'Active' : 'Suspended',
    }));

    // Update paginator following self-ledger pattern
    this.paginator.total = response.pagination?.totalItems || 0;
    this.isLoading = false;
    this.cd.detectChanges();
  }

  private handleRoleDataError(error: any): void {
    console.error('Error fetching role:', error);
    this.paginator.total = 0;
    this.isLoading = false;
    this.cd.detectChanges();
  }

  private buildFilterModel(): void {
    this.filtermodel.filters = {};

    if (this.filters.name !== '') {
      this.filtermodel.filters['name'] = '/' + this.filters.name + '/';
    }

    if (this.filters.status && typeof this.filters.status === 'object' && 'id' in this.filters.status && this.filters.status.id !== '') {
      let status = this.filters.status;
      this.filtermodel.filters['status'] = typeof status === 'object' && 'id' in status ?
        status.id === 'true' ? true : false : status; //NOSONAR // NESTED TERNARY
    }
  }

  onActionClicked(event: any): void {

    this.allAccessSelected = false;
    if (event.option.label === 'Edit') {
      this.isEdit = true;
      this.selectedRoleId = event.row.id;
      this.selectedRoleData = event.row;
      this.editRole(event.row);
    } else if (event.option.label === 'Delete') {
      this.deleteRole(event.row);
    }
  }

  deleteRole(data: TableRow): void {
    this.roleToDelete = data;
    this.deleteConfig = {
      title: 'Delete role',
      message: `Are you sure you want to delete the role "${data['name']}"? This action cannot be undone.`,
      confirmText: 'Delete',
      type: 'warning'
    };
  }

  onDeleteConfirmed(): void {
    const data = this.roleToDelete;
    this.roleToDelete = null;
    if (!data) return;

    const API_URL = '/base/delete';
    this.ApiService.post(API_URL, { model: 'role', id: data.id }).subscribe({
      next: () => {
        this.showSuccessToast('Role deleted successfully');
        this.fetchRoleData();
        this.cd.detectChanges();
      },
      error: (error: any) => {
        console.error('Error deleting role:', error);
        this.showErrorToast('Failed to delete role');
        this.cd.detectChanges();
      }
    });
  }

  editRole(data: TableRow): void {
    const API_URL = '/base/find/data/byid';
    this.ApiService.post(API_URL, {
      id: data.id,
      model: 'role',
      fields: ['status', 'name', 'desc', 'access']
    }).subscribe({
      next: (response: any) => {
        this.handleEditRoleResponse(response);
      },
      error: (error: any) => {
        console.error('Error fetching role access:', error);
      }
    });
  }

  private handleEditRoleResponse(roleData: any): void {

    if (!roleData) {
      console.warn('No role data received');
      return;
    }
    this.role = {
      name: roleData.name,
      desc: roleData.desc,
      status: roleData.status === true ?
        { id: 'true', name: 'Active' } :
        { id: 'false', name: 'Suspended' },
      access: roleData.access,
      _id: roleData._id
    };

    // Fetch the full permissions list from permission_master, then merge the
    // role's saved access onto it so newly added pages always appear in the editor.
    this.ApiService.get('/auth/get/access/roles').subscribe({
      next: (allPermissions: any) => {
        const fullList: any[] = allPermissions || [];
        const savedAccess: any[] = roleData.access || [];

        // Build a lookup from saved role: title -> { actionName -> boolean }
        // Also look inside children of saved parents
        // Use composite key "parentTitle::childTitle" to handle duplicate child names across parents
        const savedMap = new Map<string, Map<string, boolean>>();
        for (const entry of savedAccess) {
          if (entry.access && Array.isArray(entry.access)) {
            const actionMap = new Map<string, boolean>();
            for (const a of entry.access) {
              if (typeof a === 'object') actionMap.set(a.name, a.access === true);
            }
            savedMap.set(entry.title, actionMap);
          }
          // Also map children with composite key to avoid collisions
          if (entry.children && Array.isArray(entry.children)) {
            for (const child of entry.children) {
              if (child.access && Array.isArray(child.access)) {
                const childActionMap = new Map<string, boolean>();
                for (const a of child.access) {
                  if (typeof a === 'object') childActionMap.set(a.name, a.access === true);
                }
                // Use composite key: "ParentTitle::ChildTitle" to handle duplicates
                const compositeKey = `${entry.title}::${child.title}`;
                savedMap.set(compositeKey, childActionMap);
              }
            }
          }
        }

        // Rebuild access from the full API list (hierarchical: parents with children)
        // Merge saved states onto it
        const mergedAccess = fullList.map((p: any) => {
          const parentAccessArr = (p.access && p.access.length > 0) ? p.access : ['View'];
          const mergedParent: any = {
            title: p.title,
            route: p.route || '',
            order: p.order || 0,
            icon: p.icon || '',
            pageId: p.pageId || '',
            parentId: p.parentId || null,
            isParent: p.isParent !== false,
            access: parentAccessArr.map((actionName: string) => ({
              name: actionName,
              access: savedMap.get(p.title)?.get(actionName) ?? false
            })),
            children: []
          };

          // Map children
          if (p.children && Array.isArray(p.children)) {
            mergedParent.children = p.children.map((child: any) => {
              const childAccessArr = (child.access && child.access.length > 0) ? child.access : ['View'];
              // Use composite key to resolve duplicates (e.g., "Transactions" under "Payments" vs "Reports")
              const compositeKey = `${p.title}::${child.title}`;
              const childSavedMap = savedMap.get(compositeKey) || savedMap.get(child.title);
              return {
                title: child.title,
                route: child.route || '',
                order: child.order || 0,
                icon: child.icon || '',
                pageId: child.pageId || '',
                parentId: child.parentId || p.pageId,
                isParent: false,
                access: childAccessArr.map((actionName: string) => ({
                  name: actionName,
                  access: childSavedMap?.get(actionName) ?? false
                }))
              };
            });
          }

          return mergedParent;
        });

        this.processRoleData({ ...roleData, access: mergedAccess }, 'edit');
      },
      error: () => {
        // Fallback: render with only the saved access if the API fails
        this.processRoleData(roleData, 'edit');
      }
    });
  }

  getRoleAccess(): void {
    const API_URL = '/auth/get/access/roles';
    this.ApiService.get(API_URL).subscribe({
      next: (response: any) => {

        const roleData = response || [];
        if (roleData.length === 0) {
          console.warn('No role access data received');
          return;
        }
        this.processRoleData(roleData, 'Add');
      },
      error: (error: any) => {
        console.error('Error fetching role access:', error);
      }
    });
  }

  processRoleData(roleDataRes: any, type: string): void {  //NOSONAR

    let roleData;
    if (type === 'edit') {
      roleData = roleDataRes.access;
    } else {
      roleData = roleDataRes;
    }

    this.roleDataNew = [];
    let allSelected = true;

    // The API returns hierarchical data: [{title, isParent, children: [{title, access}]}]
    for (const item of roleData) {
      const parentData: any = {
        title: item.title,
        route: item.route || '',
        order: item.order || 0,
        icon: item.icon || '',
        pageId: item.pageId || '',
        parentId: item.parentId || null,
        isParent: item.isParent !== false,
        access: [],
        children: []
      };

      // Add parent's own access permissions
      if (item.access && item.access.length > 0) {
        for (const access of item.access) {
          if (type === 'edit' && typeof access === 'object') {
            parentData.access.push({ name: access.name, access: access.access === true });
            if (!access.access) allSelected = false;
          } else if (type !== 'edit') {
            parentData.access.push({ name: access, access: false });
            allSelected = false;
          }
        }
      }

      // Add children if they exist
      if (item.children && item.children.length > 0) {
        for (const child of item.children) {
          const childData: any = {
            title: child.title,
            route: child.route || '',
            order: child.order || 0,
            icon: child.icon || '',
            pageId: child.pageId || '',
            parentId: child.parentId || item.pageId,
            isParent: false,
            access: []
          };

          const childAccess = (child.access && child.access.length > 0) ? child.access : ['View'];
          for (const access of childAccess) {
            if (type === 'edit' && typeof access === 'object') {
              childData.access.push({ name: access.name, access: access.access === true });
              if (!access.access) allSelected = false;
            } else if (type !== 'edit') {
              childData.access.push({ name: access, access: false });
              allSelected = false;
            }
          }

          parentData.children.push(childData);
        }
      }

      this.roleDataNew.push(parentData);
    }

    if (type === 'edit') {
      this.allAccessSelected = allSelected;
    }

    this.isEditModalOpen = true;
    this.cd.detectChanges();
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedRoleId = null;
    this.selectedRoleData = null;
  }

  onRoleSaved(): void {

    const API_URL = '/base/create';

    // roleDataNew is already hierarchical: [{title, isParent, children: [...], access: [...]}]
    // Just save it directly
    const req: any = {
      desc: this.role.desc,
      name: this.role.name,
      status: typeof this.role.status === 'object' && 'id' in this.role.status ? this.role.status.id : this.role.status,
      access: this.roleDataNew
    };

    if (this.selectedRoleId) {
      req._id = this.selectedRoleId;
    }


    this.ApiService.post(API_URL, { model: 'role', data: req }).subscribe({
      next: (response: any) => {

        this.fetchRoleData();
        this.isEditModalOpen = false;
        this.selectedRoleId = null;
        this.selectedRoleData = null;
        this.allAccessSelected = false;
        this.showSuccessToast('Role saved successfully');
        this.cd.detectChanges();
      },
      error: (error: any) => {
        console.error('Error add role access:', error);
        this.showErrorToast('Failed to save role');
        this.cd.detectChanges();
      }
    });
  }

  onFilter({ key, value }: { key: string; value: PfPillChoice }): void {
    if (key === 'name') {
      this.filters.name = String(value);
      this.searchName();
    } else {
      this.filters.status = value;
      this.searchStatus();
    }
  }

  searchName(): void {
    // Reset pagination when searching
    this.resetPagination();
    this.fetchRoleData();
  }

  searchStatus(): void {
    // Reset pagination when searching
    this.resetPagination();
    this.isLoading = true;
    this.fetchRoleData();
  }

  toggleAllAccess(): void {
    for (const parent of this.roleDataNew) {
      // Toggle parent's own access
      if (parent.access) {
        parent.access.forEach((data: { name: string, access: boolean }) => {
          data.access = this.allAccessSelected;
        });
      }
      // Toggle children's access
      if (parent.children) {
        for (const child of parent.children) {
          if (child.access) {
            child.access.forEach((data: { name: string, access: boolean }) => {
              data.access = this.allAccessSelected;
            });
          }
        }
      }
    }
  }

  addNewRole(): void {
    this.role = this.getEmptyRole();
    this.isEdit = false;
    this.selectedRoleId = null;
    this.selectedRoleData = null;
    this.allAccessSelected = false;
    this.roleDataNew = [];
    // Modal will be opened by processRoleData after API returns
    this.getRoleAccess();
  }

  onRoleReset(): void {
    // Reset pagination when resetting filters
    this.resetPagination();
    this.filters = { name: '', desc: '', status: '' };
    this.isLoading = true;
    this.fetchRoleData();
  }

  // Method to reset pagination to page 1  
  private resetPagination(): void {
    this.paginator.page = 1;
    this.paginator.total = 0;
    this.filtermodel.page = 0;
  }

  onPageChange(event: { page: number, pageSize: number }): void {

    // Update paginator state
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;

    // Fetch data with new pagination
    this.fetchRoleData();
    this.cd.detectChanges();
  }

  onSaveResult(event: any) {
    if (event.status) {
      this.showSuccessToast(event.message);
    } else {
      this.showErrorToast(event.message);
    }
  }

  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cd.markForCheck();
      this.cd.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }
}


