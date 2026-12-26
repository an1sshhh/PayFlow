import { Component, ChangeDetectorRef, inject, OnInit, OnDestroy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import { VmsTableComponent, TableRow } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsCheckboxComponent } from '../shared/components/forms-components/vms-checkbox/vms-checkbox.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { MerchantRole, MerchantRoute, RoutePermission, RouteFilterModel } from '../shared/models/merchant-route.model';

@Component({
  selector: 'app-merchant-roles',
  standalone: true,
  imports: [FormsModule, VmsTableComponent, VmsModalComponent, VmsInputComponent, VmsButtonComponent, VmsCheckboxComponent, VmsPaginationComponent, VmsToastComponent],
  templateUrl: './merchant-roles.component.html',
  styleUrls: ['./merchant-roles.component.scss']
})
export class MerchantRolesComponent implements OnInit, OnDestroy {
  items: TableRow[] = [];
  isLoading = false;
  editAccess = false;
  isModalOpen = false;
  isEdit = false;
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';
  paginator = { page: 1, pageSize: 10, total: 0 };
  role: MerchantRole = this.emptyRole();
  activeRoutes: MerchantRoute[] = [];
  selectedRoleId: string | null = null;

  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();
  constructor(private readonly cd: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.isLoading = true;
    this.fetchRoles();
    this.simpleAccessService.getData('Masters', 'Merchant Roles').pipe(takeUntil(this.destroy$)).subscribe(data => {
      this.editAccess = data?.access?.includes('Edit') ?? false; this.cd.detectChanges();
    });
  }
  ngOnDestroy(): void { this.destroy$.next(); this.destroy$.complete(); }
  emptyRole(): MerchantRole { return { name: '', desc: '', status: true, permissions: [] }; }

  fetchRoles(): void {
    const body: RouteFilterModel = { model: 'merchant_role', filters: {}, sortby: 'createdAt', page: this.paginator.page, pagesize: this.paginator.pageSize, sortdirection: -1, fields: ['name', 'desc', 'status', 'permissions'] };
    this.apiService.post('/base/filter', body).subscribe({
      next: (response: any) => {
        const rawItems = response.data?.items || response.items || [];
        this.items = rawItems.map((item: any) => ({ ...item, id: item._id || '', status: item.status === true ? 'Active' : 'Inactive' }));
        this.paginator.total = response.pagination?.totalItems ?? 0;
        this.isLoading = false; this.cd.detectChanges();
      },
      error: () => { this.isLoading = false; this.cd.detectChanges(); }
    });
  }

  openAddModal(): void {
    this.apiService.get('/merchant-routes/list?status=true&pagesize=100').subscribe({
      next: (res: any) => {
        this.activeRoutes = res.data?.items ?? res.items ?? [];
        if (this.activeRoutes.length === 0) { this.showInfoToast('Configure merchant routes first.'); return; }
        this.isEdit = false; this.selectedRoleId = null; this.role = this.emptyRole();
        this.role.permissions = this.activeRoutes.map(r => ({ routeId: r.routeId, access: { view: false, create: false, update: false, delete: false } }));
        this.isModalOpen = true; this.cd.detectChanges();
      },
      error: () => { this.showErrorToast('Failed to load routes'); }
    });
  }

  onActionClicked(event: any): void {
    if (event.option.label === 'Edit') { this.selectedRoleId = event.row.id; this.loadRoleForEdit(event.row); }
    else if (event.option.label === 'Delete') { this.confirmDelete(event.row); }
  }

  loadRoleForEdit(row: TableRow): void {
    this.apiService.get('/merchant-routes/list?status=true&pagesize=100').subscribe({
      next: (res: any) => {
        this.activeRoutes = res.data?.items ?? res.items ?? [];
        this.apiService.post('/base/find/data/byid', { id: row['id'] || row['_id'], model: 'merchant_role', fields: ['name', 'desc', 'status', 'permissions'] }).subscribe({
          next: (data: any) => {
            this.role = { ...data, permissions: data.permissions || [] };
            this.activeRoutes.forEach(r => {
              if (!this.role.permissions.find((p: RoutePermission) => p.routeId === r.routeId)) {
                this.role.permissions.push({ routeId: r.routeId, access: { view: false, create: false, update: false, delete: false } });
              }
            });
            this.isEdit = true; this.isModalOpen = true; this.cd.detectChanges();
          },
          error: () => { this.showErrorToast('Failed to load role data'); }
        });
      },
      error: () => { this.showErrorToast('Failed to load routes'); }
    });
  }

  getPermissionForRoute(routeId: string): RoutePermission {
    let perm = this.role.permissions.find(p => p.routeId === routeId);
    if (!perm) { perm = { routeId, access: { view: false, create: false, update: false, delete: false } }; this.role.permissions.push(perm); }
    return perm;
  }

  saveRole(): void {
    if (!this.role.name?.trim()) { this.showErrorToast('Role name is required'); return; }
    if (this.isEdit && this.selectedRoleId) {
      this.apiService.patch(`/merchant-roles/${this.selectedRoleId}`, this.role).subscribe({
        next: () => { this.isModalOpen = false; this.fetchRoles(); this.showSuccessToast('Role updated'); },
        error: (err: any) => { this.showErrorToast(err?.error?.message ?? 'Failed to update role'); }
      });
    } else {
      this.apiService.post('/merchant-roles/create', this.role).subscribe({
        next: () => { this.isModalOpen = false; this.fetchRoles(); this.showSuccessToast('Role created'); },
        error: (err: any) => { this.showErrorToast(err?.error?.message ?? 'Failed to create role'); }
      });
    }
  }

  confirmDelete(row: TableRow): void {
    const id = row['id'] || row['_id'];
    this.apiService.get(`/merchant-roles/${id}/in-use`).subscribe({
      next: (res: any) => {
        if (res.count > 0) { this.showWarningToast(`Role is in use by ${res.count} user(s). Cannot delete.`); return; }
        this.apiService.delete(`/merchant-roles/${id}`).subscribe({
          next: () => { this.fetchRoles(); this.showSuccessToast('Role deleted'); },
          error: () => { this.showErrorToast('Failed to delete role'); }
        });
      },
      error: () => { this.showErrorToast('Failed to check role usage'); }
    });
  }

  onModalClose(): void { this.isModalOpen = false; this.selectedRoleId = null; }
  onPageChange(event: { page: number; pageSize: number }): void { this.paginator.page = event.page; this.paginator.pageSize = event.pageSize; this.fetchRoles(); this.cd.detectChanges(); }
  onToastClosed(): void { this.showToast = false; this.cd.detectChanges(); }
  private showSuccessToast(m: string): void { this.showToast = false; setTimeout(() => { this.toastMessage = m; this.toastType = 'success'; this.showToast = true; this.cd.markForCheck(); this.cd.detectChanges(); }, 10); }
  private showErrorToast(m: string): void { this.showToast = false; setTimeout(() => { this.toastMessage = m; this.toastType = 'error'; this.showToast = true; this.cd.markForCheck(); this.cd.detectChanges(); }, 10); }
  private showWarningToast(m: string): void { this.showToast = false; setTimeout(() => { this.toastMessage = m; this.toastType = 'warning'; this.showToast = true; this.cd.markForCheck(); this.cd.detectChanges(); }, 10); }
  private showInfoToast(m: string): void { this.showToast = false; setTimeout(() => { this.toastMessage = m; this.toastType = 'info'; this.showToast = true; this.cd.markForCheck(); this.cd.detectChanges(); }, 10); }
}
