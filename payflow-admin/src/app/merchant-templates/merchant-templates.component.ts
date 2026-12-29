import { Component, OnInit, OnDestroy, ChangeDetectorRef, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import {
  PfButtonComponent, PfDescriptionListComponent, PfInputComponent, PfModalComponent, PfPaginationComponent, PfTableComponent, PfToastComponent, type PfDescriptionItem, type TableColumn, type TableRow,
  PfFilterPillsComponent, type PfPillFilter, type PfPillChoice,
} from '../ui';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

const MODEL = 'merchant_templates';

interface TemplateData {
  _id: string;
  id: string;
  itemName: string;
  createdAt?: string;
  updatedAt?: string;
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
  selector: 'app-merchant-templates',
  imports: [FormsModule, PfFilterPillsComponent, PfTableComponent, PfPaginationComponent, PfButtonComponent, PfModalComponent, PfToastComponent, PfDescriptionListComponent, PfInputComponent],
  templateUrl: './merchant-templates.component.html',
  styleUrl: './merchant-templates.component.scss'
})
export class MerchantTemplatesComponent implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  // ── Table ──────────────────────────────────────────────────────
  items: TableRow[] = [];
  isLoading = false;

  tableColumns: TableColumn[] = [
    { key: 'templateId', label: 'Template ID', card: 'summary' },
    { key: 'itemName', label: 'Template name', card: 'title' },
    { key: 'createdAt', label: 'Created', type: 'date', filterFormat: 'dd MMM yyyy, HH:mm:ss', card: 'detail' },
    { key: 'updatedAt', label: 'Updated', type: 'date', filterFormat: 'dd MMM yyyy, HH:mm:ss', card: 'detail' }
  ];

  // ── Pagination ─────────────────────────────────────────────────
  paginator = { page: 1, pageSize: 10, total: 0 };
  filtermodel: FilterModel = {
    model: MODEL,
    filters: {},
    sortby: 'createdAt',
    page: 1,
    pagesize: 10,
    sortdirection: -1,
    fields: ['_id', 'id', 'itemName', 'createdAt', 'updatedAt']
  };

  // ── Filters ────────────────────────────────────────────────────
  filters = { id: '', itemName: '' };
  readonly filterFields: PfPillFilter[] = [
    { key: 'id', label: 'Template ID' },
    { key: 'itemName', label: 'Template name' }
  ];

  // ── Modal ──────────────────────────────────────────────────────
  isEditModalOpen = false;
  isEdit = false;
  isViewMode = false;
  selectedId: string | null = null;
  editItem: { id: string; itemName: string } = { id: '', itemName: '' };

  // ── Access Control ─────────────────────────────────────────────
  canEdit = true;  // Default true — Edit is always available to users who can navigate here

  // ── Toast ──────────────────────────────────────────────────────
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  /** What the view dialog shows. */
  get details(): PfDescriptionItem[] {
    return [{ label: 'Template ID', value: this.editItem.id }, { label: 'Template name', value: this.editItem.itemName }];
  }

  get tableActions() {
    const actions: { label: string; icon: string }[] = [];
    actions.push({ label: 'View', icon: 'view' });
    if (this.canEdit) actions.push({ label: 'Edit', icon: 'edit' });
    return actions;
  }

  ngOnInit(): void {
    this.isLoading = true;
    this.simpleAccessService.getData('Masters', 'Merchant SL Templates')
      .pipe(takeUntil(this.destroy$))
      .subscribe(data => {
        if (data?.access) {
          this.canEdit = data.access.includes('Edit');
        }
        this.cd.detectChanges();
      });
    this.fetchData();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ── Data fetching ──────────────────────────────────────────────
  fetchData(): void {
    this.buildFilters();
    this.filtermodel.page = this.paginator.page;
    this.filtermodel.pagesize = this.paginator.pageSize;
    this.isLoading = true;

    this.apiService.post('/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {
        const rawItems = res.data?.items || res.items || [];
        this.items = rawItems.map((item: TemplateData) => ({
          ...item,
          id: item._id || '',          // id = _id for TableRow internal use (API calls)
          templateId: item.id || ''     // Preserve business id for column display
        }));
        this.paginator.total = res.pagination?.totalItems || 0;
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: () => {
        this.items = [];
        this.paginator.total = 0;
        this.isLoading = false;
        this.cd.detectChanges();
      }
    });
  }

  private buildFilters(): void {
    this.filtermodel.filters = {};
    if (this.filters.id.trim()) {
      this.filtermodel.filters['id'] = '/' + this.escapeRegex(this.filters.id) + '/';
    }
    if (this.filters.itemName.trim()) {
      this.filtermodel.filters['itemName'] = '/' + this.escapeRegex(this.filters.itemName) + '/';
    }
  }

  /** Escape MongoDB regex special characters to prevent NoSQL injection / unintended matching. */
  private escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // ── Search / Reset ─────────────────────────────────────────────
  onFilter({ key, value }: { key: string; value: PfPillChoice }): void {
    this.filters = { ...this.filters, [key]: String(value) };
    this.search();
  }

  search(): void {
    this.paginator.page = 1;
    this.fetchData();
  }

  resetFilters(): void {
    this.filters = { id: '', itemName: '' };
    this.paginator.page = 1;
    this.fetchData();
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchData();
  }

  // ── Modal operations ───────────────────────────────────────────
  addNew(): void {
    this.isEdit = false;
    this.isViewMode = false;
    this.selectedId = null;
    this.editItem = { id: '', itemName: '' };
    this.isEditModalOpen = true;
  }

  onActionClicked(event: any): void {
    if (event.option.label === 'View') {
      this.openView(event.row);
    } else if (event.option.label === 'Edit') {
      this.openEdit(event.row);
    }
  }

  openView(row: TableRow): void {
    this.isViewMode = true;
    this.editItem = { id: String(row['templateId'] || row['id'] || ''), itemName: String(row['itemName'] || '') };
    this.isEditModalOpen = true;
  }

  openEdit(row: TableRow): void {
    this.apiService
      .post('/base/find/data/byid', {
        id: row['id'],                // id here is _id (for the API call)
        model: MODEL,
        fields: ['_id', 'id', 'itemName']
      })
      .subscribe({
        next: (data: any) => {
          if (!data) return;
          this.isEdit = true;
          this.isViewMode = false;
          this.selectedId = data._id;
          this.editItem = { id: String(data.id || ''), itemName: String(data.itemName || '') };
          this.isEditModalOpen = true;
          this.cd.detectChanges();
        },
        error: () => {
          this.triggerToast('Failed to load template details', 'error');
        }
      });
  }

  onSave(): void {
    if (this.isViewMode) return;
    const idVal = this.editItem.id.trim();
    const nameVal = this.editItem.itemName.trim();

    if (!idVal || !nameVal) {
      this.triggerToast('Both Template ID and Template Name are required', 'error');
      return;
    }

    const payload: any = { id: idVal, itemName: nameVal };
    if (this.selectedId) payload._id = this.selectedId;

    this.apiService.post('/base/create', { model: MODEL, data: payload }).subscribe({
      next: () => {
        this.triggerToast(this.isEdit ? 'Template updated successfully' : 'Template created successfully', 'success');
        this.isEditModalOpen = false;
        this.selectedId = null;
        this.fetchData();
      },
      error: (err: any) => {
        const msg = err?.error?.message || err?.message || 'Failed to save template';
        this.triggerToast(msg, 'error');
      }
    });
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.isViewMode = false;
    this.selectedId = null;
  }

  // ── Toast helpers ──────────────────────────────────────────────
  private triggerToast(msg: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = msg;
      this.toastType = type;
      this.showToast = true;
      this.cd.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }
}
