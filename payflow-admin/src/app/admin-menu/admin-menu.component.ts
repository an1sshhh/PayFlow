import { Component, ChangeDetectorRef, inject, OnInit, OnDestroy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import { PfButtonComponent, PfInputComponent, PfModalComponent, PfPaginationComponent, PfSelectComponent, PfTableComponent, PfToastComponent, type ActionOption, type TableColumn, type TableRow } from '../ui';
import { PermissionTagsComponent } from './permission-tags/permission-tags.component';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { AdminMenuItem } from '../shared/models/merchant-route.model';

@Component({
  selector: 'app-admin-menu',
  standalone: true,
  imports: [FormsModule, PermissionTagsComponent, PfTableComponent, PfPaginationComponent, PfButtonComponent, PfModalComponent, PfToastComponent, PfInputComponent, PfSelectComponent],
  templateUrl: './admin-menu.component.html',
  styleUrls: ['./admin-menu.component.scss']
})
export class AdminMenuComponent implements OnInit, OnDestroy {
  items: TableRow[] = [];
  readonly columns: TableColumn[] = [
    { key: 'label', label: 'Label', card: 'title' },
    { key: 'route', label: 'Route', card: 'summary' },
    { key: 'parentMenuId', label: 'Parent', card: 'summary' },
    { key: 'icon', label: 'Icon', card: 'detail' },
    { key: 'order', label: 'Order', type: 'number', card: 'detail' },
    { key: 'status', label: 'Status', type: 'badge' }
  ];
  readonly editOptions: ActionOption[] = [{ label: 'Edit', icon: 'edit' }];
  readonly noOptions: ActionOption[] = [];
  /** Ids are the stored values. */
  readonly statusOptions = [{ id: true, itemName: 'Active' }, { id: false, itemName: 'Inactive' }];
  isLoading = false;
  editAccess = false;
  isModalOpen = false;
  isEdit = false;
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';
  paginator = { page: 1, pageSize: 10, total: 0 };
  menuEntry: AdminMenuItem = this.emptyEntry();
  parentMenuOptions: { id: string; itemName: string }[] = [];
  menuIdError = '';
  newPermission = '';

  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();
  constructor(private readonly cd: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.isLoading = true;
    this.fetchEntries();
    this.simpleAccessService.getData('Masters', 'Admin Menu').pipe(takeUntil(this.destroy$)).subscribe(data => {
      this.editAccess = data?.access?.includes('Edit') ?? false;
      this.cd.detectChanges();
    });
  }
  ngOnDestroy(): void { this.destroy$.next(); this.destroy$.complete(); }

  emptyEntry(): AdminMenuItem {
    return { menuId: '', label: '', route: '', icon: '', parentMenuId: null, order: 0, status: true, availablePermissions: ['View'] };
  }

  fetchEntries(): void {
    this.apiService.get(`/admin-menu/list?page=${this.paginator.page}&pagesize=${this.paginator.pageSize}`).subscribe({
      next: (response: any) => {
        const rawItems = response.data?.items || response.items || [];
        this.items = rawItems.map((item: any) => ({ ...item, id: item._id || '', status: item.status === true ? 'Active' : 'Inactive' }));
        this.paginator.total = response.data?.pagination?.totalItems ?? response.pagination?.totalItems ?? 0;
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: () => { this.isLoading = false; this.cd.detectChanges(); }
    });
  }

  openAddModal(): void {
    this.isEdit = false; this.menuEntry = this.emptyEntry(); this.menuIdError = ''; this.newPermission = '';
    this.loadParentMenuOptions(); this.isModalOpen = true;
  }

  private loadParentMenuOptions(): void {
    this.apiService.get('/admin-menu/list?pagesize=200').subscribe({
      next: (response: any) => {
        const allItems = response.data?.items || response.items || [];
        this.parentMenuOptions = allItems.filter((i: any) => !i.parentMenuId).map((p: any) => ({ id: p.menuId, itemName: p.label }));
        this.cd.detectChanges();
      }, error: () => {}
    });
  }

  loadEntryForEdit(row: TableRow): void {
    this.menuEntry = { ...row as any }; this.menuIdError = ''; this.newPermission = '';
    this.loadParentMenuOptions(); this.isModalOpen = true; this.cd.detectChanges();
  }

  saveEntry(): void {
    if (this.isEdit) {
      this.apiService.patch(`/admin-menu/${this.menuEntry._id}`, this.menuEntry).subscribe({
        next: () => { this.isModalOpen = false; this.fetchEntries(); this.showSuccessToast('Menu entry updated'); },
        error: (err: any) => { this.showErrorToast(err?.error?.message ?? 'Failed to update entry'); }
      });
    } else {
      this.apiService.post('/admin-menu/create', this.menuEntry).subscribe({
        next: () => { this.isModalOpen = false; this.fetchEntries(); this.showSuccessToast('Menu entry created'); },
        error: (err: any) => {
          const msg = err?.error?.message ?? '';
          if (msg.toLowerCase().includes('already exists') || err?.status === 400) { this.menuIdError = 'Menu ID already exists'; }
          else { this.showErrorToast(msg || 'Failed to create entry'); }
        }
      });
    }
  }

  onActionClicked(event: any): void { if (event.option.label === 'Edit') { this.isEdit = true; this.loadEntryForEdit(event.row); } }
  onPageChange(event: { page: number; pageSize: number }): void { this.paginator.page = event.page; this.paginator.pageSize = event.pageSize; this.fetchEntries(); this.cd.detectChanges(); }
  onModalClose(): void { this.isModalOpen = false; this.menuIdError = ''; this.newPermission = ''; }
  addPermission(): void { const p = this.newPermission.trim(); if (p && !this.menuEntry.availablePermissions.includes(p)) { this.menuEntry.availablePermissions = [...this.menuEntry.availablePermissions, p]; this.newPermission = ''; } }
  removePermission(permission: string): void { this.menuEntry.availablePermissions = this.menuEntry.availablePermissions.filter(p => p !== permission); }
  onToastClosed(): void { this.showToast = false; this.cd.detectChanges(); }
  private showSuccessToast(message: string): void { this.showToast = false; setTimeout(() => { this.toastMessage = message; this.toastType = 'success'; this.showToast = true; this.cd.markForCheck(); this.cd.detectChanges(); }, 10); }
  private showErrorToast(message: string): void { this.showToast = false; setTimeout(() => { this.toastMessage = message; this.toastType = 'error'; this.showToast = true; this.cd.markForCheck(); this.cd.detectChanges(); }, 10); }
}
