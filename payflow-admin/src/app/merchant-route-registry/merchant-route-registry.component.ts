import { Component, ChangeDetectorRef, inject, OnInit, OnDestroy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import { PfButtonComponent, PfInputComponent, PfModalComponent, PfPaginationComponent, PfSelectComponent, PfTableComponent, PfToastComponent, type ActionOption, type TableColumn, type TableRow } from '../ui';
import { PermissionTagsComponent } from '../admin-menu/permission-tags/permission-tags.component';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { MerchantRoute, RouteFilterModel } from '../shared/models/merchant-route.model';

@Component({
  selector: 'app-merchant-route-registry',
  standalone: true,
  imports: [FormsModule, PermissionTagsComponent, PfTableComponent, PfPaginationComponent, PfButtonComponent, PfModalComponent, PfToastComponent, PfInputComponent, PfSelectComponent],
  templateUrl: './merchant-route-registry.component.html',
  styleUrls: ['./merchant-route-registry.component.scss']
})
export class MerchantRouteRegistryComponent implements OnInit, OnDestroy {
  items: TableRow[] = [];
  readonly columns: TableColumn[] = [
    { key: 'title', label: 'Title', card: 'title' },
    { key: 'page', label: 'Route path', card: 'summary' },
    { key: 'parentRouteId', label: 'Parent', card: 'summary' },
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
  route: MerchantRoute = this.emptyRoute();
  topLevelRoutes: MerchantRoute[] = [];
  routeIdError = '';
  newPermission = '';

  get topLevelRouteOptions(): { id: string; itemName: string }[] {
    return this.topLevelRoutes.map(r => ({ id: r.routeId, itemName: r.title || r.routeId }));
  }

  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();
  constructor(private readonly cd: ChangeDetectorRef) {}

  ngOnInit(): void {
    this.isLoading = true;
    this.fetchRoutes();
    this.simpleAccessService.getData('Masters', 'Merchant Routes').pipe(takeUntil(this.destroy$)).subscribe(data => {
      this.editAccess = data?.access?.includes('Edit') ?? false; this.cd.detectChanges();
    });
  }
  ngOnDestroy(): void { this.destroy$.next(); this.destroy$.complete(); }

  emptyRoute(): MerchantRoute {
    return { routeId: '', title: '', page: '/', order: 0, status: true, parentRouteId: null, availablePermissions: ['view'] };
  }

  fetchRoutes(): void {
    const body: RouteFilterModel = { model: 'merchant_route_registry', filters: {}, sortby: 'order', page: this.paginator.page, pagesize: this.paginator.pageSize, sortdirection: 1, fields: ['routeId', 'title', 'page', 'parentRouteId', 'order', 'status', 'availablePermissions'] };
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
    this.isEdit = false; this.route = this.emptyRoute(); this.routeIdError = ''; this.newPermission = '';
    this.loadTopLevelRoutes(); this.isModalOpen = true;
  }

  private loadTopLevelRoutes(): void {
    const body: RouteFilterModel = { model: 'merchant_route_registry', filters: { parentRouteId: null }, sortby: 'order', page: 1, pagesize: 1000, sortdirection: 1, fields: ['routeId', 'title', 'order'] };
    this.apiService.post('/base/filter', body).subscribe({
      next: (response: any) => {
        this.topLevelRoutes = (response.data?.items || response.items || []).map((item: any) => ({ ...item, _id: item._id || '' }));
        this.cd.detectChanges();
      }, error: () => {}
    });
  }

  loadRouteForEdit(row: TableRow): void {
    this.apiService.post('/base/find/data/byid', { id: row['id'] || row['_id'], model: 'merchant_route_registry', fields: ['routeId', 'title', 'page', 'order', 'status', 'parentRouteId', 'availablePermissions'] }).subscribe({
      next: (data: any) => { this.route = { ...data }; this.routeIdError = ''; this.newPermission = ''; this.loadTopLevelRoutes(); this.isModalOpen = true; this.cd.detectChanges(); },
      error: () => { this.showErrorToast('Failed to load route data'); }
    });
  }

  saveRoute(): void {
    if (!this.isEdit) {
      const duplicate = this.items.find(item => item['routeId'] === this.route.routeId);
      if (duplicate) { this.routeIdError = 'Route ID already exists'; return; }
    }
    this.routeIdError = '';
    if (this.isEdit) {
      this.apiService.patch(`/merchant-routes/${this.route._id}`, this.route).subscribe({
        next: () => { this.isModalOpen = false; this.fetchRoutes(); this.showSuccessToast('Route saved successfully'); },
        error: (err: any) => { this.showErrorToast(err?.message ?? 'Failed to save route'); }
      });
    } else {
      this.apiService.post('/merchant-routes/create', this.route).subscribe({
        next: () => { this.isModalOpen = false; this.fetchRoutes(); this.showSuccessToast('Route created successfully'); },
        error: (err: any) => { this.showErrorToast(err?.message ?? 'Failed to create route'); }
      });
    }
  }

  onActionClicked(event: any): void { if (event.option.label === 'Edit') { this.isEdit = true; this.loadRouteForEdit(event.row); } }
  onPageChange(event: { page: number; pageSize: number }): void { this.paginator.page = event.page; this.paginator.pageSize = event.pageSize; this.fetchRoutes(); this.cd.detectChanges(); }
  onModalClose(): void { this.isModalOpen = false; this.routeIdError = ''; this.newPermission = ''; }
  addPermission(): void { const p = this.newPermission.trim(); if (p && !this.route.availablePermissions.includes(p)) { this.route.availablePermissions = [...this.route.availablePermissions, p]; this.newPermission = ''; } }
  removePermission(permission: string): void { this.route.availablePermissions = this.route.availablePermissions.filter(p => p !== permission); }
  onToastClosed(): void { this.showToast = false; this.cd.detectChanges(); }
  private showSuccessToast(message: string): void { this.showToast = false; setTimeout(() => { this.toastMessage = message; this.toastType = 'success'; this.showToast = true; this.cd.markForCheck(); this.cd.detectChanges(); }, 10); }
  private showErrorToast(message: string): void { this.showToast = false; setTimeout(() => { this.toastMessage = message; this.toastType = 'error'; this.showToast = true; this.cd.markForCheck(); this.cd.detectChanges(); }, 10); }
}
