import { Component, ChangeDetectorRef, inject, OnInit, OnDestroy } from '@angular/core';

import { FormsModule } from '@angular/forms';

import {
  PfButtonComponent, PfConfirmationDialogComponent, PfInputComponent, PfModalComponent, PfPaginationComponent, PfSelectComponent, PfTableComponent, PfToastComponent, type ConfirmationConfig, type PfSelectOption, type TableColumn, type TableRow,
  PfFilterPillsComponent, type PfPillFilter, type PfPillChoice,
} from '../ui';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

const MODEL = 'permission_master';

interface RoutingPage {
  _id: string;
  panel: PfSelectOption | string;
  pageId: string;
  parentId: PfSelectOption | string | null;
  label: string;
  route: string;
  icon: string;
  svg: string;
  accessText: string;          // comma-separated in the form; split to array on save
  order: number;
  status: PfSelectOption | string | boolean;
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

@Component({
  selector: 'app-routing-pages',
  standalone: true,
  imports: [FormsModule, PfFilterPillsComponent, PfTableComponent, PfPaginationComponent, PfButtonComponent, PfModalComponent, PfToastComponent, PfConfirmationDialogComponent, PfInputComponent, PfSelectComponent],
  templateUrl: './routing-pages.component.html',
  styleUrls: ['./routing-pages.component.scss']
})
export class RoutingPagesComponent implements OnInit, OnDestroy {
  // Table data
  items: TableRow[] = [];
  isLoading = false;

  paginator = { page: 1, pageSize: 10, total: 0 };

  filtermodel: FilterModel = this.getDefaultFilterModel();
  filters: { panel: PfPillChoice; label: string } = { panel: '', label: '' };

  // Static option sets
  panelOptions: PfSelectOption[] = [
    { id: 'admin', itemName: 'Admin (Role Management)' },
    { id: 'merchant', itemName: 'Merchant (User Management)' }
  ];
  readonly filterFields: PfPillFilter[] = [
    { key: 'panel', label: 'Panel', options: this.panelOptions },
    { key: 'label', label: 'Label' }
  ];
  readonly columns: TableColumn[] = [
    { key: 'panelLabel', label: 'Panel', card: 'summary' },
    { key: 'label', label: 'Label', card: 'title' },
    { key: 'route', label: 'Route', card: 'summary' },
    { key: 'parentLabel', label: 'Parent', card: 'detail' },
    { key: 'accessText', label: 'Permissions', card: 'detail' },
    { key: 'status', label: 'Status', type: 'badge' }
  ];
  statusOptions: PfSelectOption[] = [
    { id: 'true', itemName: 'Active' },
    { id: 'false', itemName: 'Suspended' }
  ];

  // Permission options for the multiselect dropdown
  permissionOptions: PfSelectOption[] = [
    { id: 'View', itemName: 'View' },
    { id: 'Edit', itemName: 'Edit' },
    { id: 'Delete', itemName: 'Delete' },
    { id: 'Export', itemName: 'Export' },
    // Payments → Transactions only: shows the transaction popup's Order Journey.
    { id: 'Order Journey', itemName: 'Order Journey' }
  ];
  selectedPermissions: PfSelectOption[] = [];

  // Parent lookups derived from all nodes
  private allNodes: any[] = [];
  parentMap: Record<string, string> = {};        // pageId -> label
  parentOptions: PfSelectOption[] = [{ id: '', itemName: '— None (top-level) —' }];

  // The page waiting for the answer to "Delete routing page?"
  pageToDelete: TableRow | null = null;
  deleteConfig: ConfirmationConfig = {};

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Modal
  isEditModalOpen = false;
  selectedId: string | null = null;
  page: RoutingPage = this.getEmptyPage();

  // Page actions controlled by user's role access
  editAccess = false;
  deleteAccess = false;

  get tableActions(): { label: string; icon: string }[] {
    const actions: { label: string; icon: string }[] = [];
    if (this.editAccess) actions.push({ label: 'Edit', icon: 'edit' });
    if (this.deleteAccess) actions.push({ label: 'Delete', icon: 'delete' });
    return actions;
  }

  private readonly ApiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();

  constructor(private readonly cd: ChangeDetectorRef) { }

  ngOnInit(): void {
    this.isLoading = true;
    this.initializeAccessControl();
    this.loadAllNodes();
    this.fetchData();
  }

  private initializeAccessControl(): void {
    this.simpleAccessService.getData('Masters', 'Routing Pages').pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access) {
        this.editAccess = data.access.includes('Edit');
        this.deleteAccess = data.access.includes('Delete');
      }
      this.cd.detectChanges();
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private getDefaultFilterModel(): FilterModel {
    return {
      model: MODEL,
      filters: {},
      sortby: 'order',
      page: 0,
      pagesize: 10,
      sortdirection: 1,
      fields: ['panel', 'pageId', 'parentId', 'label', 'route', 'icon', 'svg', 'access', 'order', 'status']
    };
  }

  private getEmptyPage(): RoutingPage {
    return {
      _id: '',
      panel: this.panelOptions[0],
      pageId: '',
      parentId: '',
      label: '',
      route: '',
      icon: '',
      svg: '',
      accessText: '',
      order: 0,
      status: { id: 'true', itemName: 'Active' }
    };
  }

  // -------- list --------
  fetchData(): void {
    this.buildFilterModel();
    this.filtermodel.page = this.paginator.page;
    this.filtermodel.pagesize = this.paginator.pageSize;

    this.ApiService.post('/base/filter', this.filtermodel).subscribe({
      next: (response: any) => {
        const rawItems = response.data?.items || response.items || [];
        this.items = rawItems.map((item: any) => ({
          ...item,
          id: item._id || '',
          panelLabel: item.panel === 'admin' ? 'Admin' : 'Merchant',
          parentLabel: item.parentId ? (this.parentMap[item.parentId] || item.parentId) : '',
          accessText: Array.isArray(item.access) && item.access.length ? item.access.join(', ') : '',
          status: item.status === true ? 'Active' : 'Suspended'
        }));
        this.paginator.total = response.pagination?.totalItems || 0;
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: (error: any) => {
        console.error('Error fetching routing pages:', error);
        this.items = [];
        this.paginator.total = 0;
        this.isLoading = false;
        this.cd.detectChanges();
      }
    });
  }

  private buildFilterModel(): void {
    this.filtermodel.filters = {};
    const panel = this.filters.panel;
    const panelId = typeof panel === 'object' && panel ? panel.id : panel;
    if (panelId) {
      this.filtermodel.filters['panel'] = panelId;
    }
    if (this.filters.label !== '') {
      this.filtermodel.filters['label'] = '/' + this.filters.label + '/';
    }
  }

  /** Load every node (both panels) once to build parent label map + parent select. */
  private loadAllNodes(): void {
    this.ApiService.post('/base/filter', {
      model: MODEL,
      filters: {},
      sortby: 'order',
      page: 1,
      pagesize: 1000,
      sortdirection: 1,
      fields: ['panel', 'pageId', 'parentId', 'label']
    }).subscribe({
      next: (response: any) => {
        this.allNodes = response.data?.items || response.items || [];
        this.parentMap = {};
        this.allNodes.forEach(n => { this.parentMap[n.pageId] = n.label; });
        this.refreshParentOptions();
        // refresh derived columns now that the map is available
        this.items = this.items.map(it => ({
          ...it,
          parentLabel: it['parentId'] ? (this.parentMap[it['parentId'] as string] || it['parentId']) : ''
        }));
        this.cd.detectChanges();
      },
      error: () => { /* parent select just stays empty */ }
    });
  }

  /** Top-level nodes of the currently selected panel become parent options. */
  refreshParentOptions(): void {
    const panel = this.page.panel;
    const panelId = typeof panel === 'object' && panel ? panel.id : panel;
    const tops = this.allNodes.filter(n => n.panel === panelId && !n.parentId);
    this.parentOptions = [
      { id: '', itemName: '— None (top-level) —' },
      ...tops.map(t => ({ id: t.pageId, itemName: `${t.label} (${t.pageId})` }))
    ];
  }

  // -------- modal --------
  addNew(): void {
    this.selectedId = null;
    this.page = this.getEmptyPage();
    this.selectedPermissions = [];
    this.refreshParentOptions();
    this.isEditModalOpen = true;
  }

  onActionClicked(event: any): void {
    if (event.option.label === 'Edit') {
      this.editPage(event.row);
    } else if (event.option.label === 'Delete') {
      this.deletePage(event.row);
    }
  }

  editPage(row: TableRow): void {
    this.ApiService.post('/base/find/data/byid', {
      id: row['id'],
      model: MODEL,
      fields: ['panel', 'pageId', 'parentId', 'label', 'route', 'icon', 'svg', 'access', 'order', 'status']
    }).subscribe({
      next: (data: any) => {
        if (!data) return;
        this.selectedId = data._id;
        this.page = {
          _id: data._id,
          panel: this.panelOptions.find(o => o.id === data.panel) || this.panelOptions[0],
          pageId: data.pageId || '',
          parentId: data.parentId || '',
          label: data.label || '',
          route: data.route || '',
          icon: data.icon || '',
          svg: data.svg || '',
          accessText: Array.isArray(data.access) ? data.access.join(', ') : '',
          order: typeof data.order === 'number' ? data.order : 0,
          status: data.status === false
            ? { id: 'false', itemName: 'Suspended' }
            : { id: 'true', itemName: 'Active' }
        };
        this.refreshParentOptions();
        // Preselect the parent option object
        const pid = this.page.parentId as string;
        this.page.parentId = this.parentOptions.find(o => o.id === pid) || this.parentOptions[0];
        // Set selected permissions from existing access array
        const accessArr = Array.isArray(data.access) ? data.access : [];
        this.selectedPermissions = accessArr.map((a: string) => {
          const existing = this.permissionOptions.find(o => o.id === a);
          return existing || { id: a, itemName: a };
        });
        this.isEditModalOpen = true;
        this.cd.detectChanges();
      },
      error: (error: any) => console.error('Error loading routing page:', error)
    });
  }

  onSave(): void {
    const panelId = this.readId(this.page.panel);
    const parentId = this.readId(this.page.parentId);
    const statusId = this.readId(this.page.status);

    if (!panelId || !this.page.label?.trim()) {
      this.showErrorToast('Panel and Label are required');
      return;
    }

    const access = Array.isArray(this.selectedPermissions)
      ? this.selectedPermissions.map((p: any) => p.id || p.itemName || p).filter(Boolean)
      : [];

    const data: any = {
      panel: panelId,
      pageId: this.page.pageId?.trim() || this.slug(this.page.route) || this.slug(this.page.label),
      parentId: parentId || null,
      label: this.page.label.trim(),
      route: this.page.route?.trim() || '',
      icon: this.page.icon?.trim() || '',
      svg: this.page.svg?.trim() || '',
      access,
      order: Number(this.page.order) || 0,
      status: statusId === 'true' || statusId === true
    };
    if (this.selectedId) data._id = this.selectedId;

    this.ApiService.post('/base/create', { model: MODEL, data }).subscribe({
      next: () => {
        this.showSuccessToast('Routing page saved successfully');
        this.isEditModalOpen = false;
        this.selectedId = null;
        this.loadAllNodes();
        this.fetchData();
      },
      error: (error: any) => {
        console.error('Error saving routing page:', error);
        this.showErrorToast(error?.error?.message || 'Failed to save routing page');
      }
    });
  }

  deletePage(row: TableRow): void {
    if (!this.deleteAccess) {
      this.showErrorToast('You do not have permission to delete routing pages.');
      return;
    }
    this.pageToDelete = row;
    this.deleteConfig = {
      title: 'Delete routing page',
      message: `Delete routing page "${row['label']}"? This cannot be undone.`,
      confirmText: 'Delete',
      type: 'warning'
    };
  }

  onDeleteConfirmed(): void {
    const row = this.pageToDelete;
    this.pageToDelete = null;
    if (!row) return;

    this.ApiService.post('/base/delete', { model: MODEL, id: row['id'] }).subscribe({
      next: () => {
        this.showSuccessToast('Routing page deleted');
        this.loadAllNodes();
        this.fetchData();
      },
      error: (error: any) => {
        console.error('Error deleting routing page:', error);
        this.showErrorToast(error?.error?.message || 'Failed to delete routing page');
      }
    });
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedId = null;
  }

  // -------- filters / pagination --------
  onFilter({ key, value }: { key: string; value: PfPillChoice }): void {
    if (key === 'panel') this.filters.panel = value;
    else this.filters.label = String(value);
    this.search();
  }

  search(): void {
    this.paginator.page = 1;
    this.fetchData();
  }

  reset(): void {
    this.filters = { panel: '', label: '' };
    this.paginator.page = 1;
    this.isLoading = true;
    this.fetchData();
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchData();
  }

  // -------- helpers --------
  private readId(v: PfSelectOption | string | boolean | null): any {
    return v && typeof v === 'object' && 'id' in v ? (v as PfSelectOption).id : v; //NOSONAR
  }

  private slug(s: string): string {
    // Preserve underscores: the pageId is used verbatim as the access key, and
    // menu ids commonly use underscores (e.g. /payin_dashboard -> payin_dashboard).
    return String(s || '').trim().toLowerCase()
      .replace(/^\/+/, '')
      .replace(/[^a-z0-9_]+/g, '-')
      .replace(/^-+|-+$/g, ''); //NOSONAR
  }

  private showSuccessToast(message: string): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'success';
      this.showToast = true;
      this.cd.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'error';
      this.showToast = true;
      this.cd.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }
}
