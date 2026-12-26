import { Component, ChangeDetectorRef, inject, OnInit, OnDestroy } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, debounceTime, distinctUntilChanged } from 'rxjs';

import { VmsTableComponent, TableRow } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';

import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent, VmsSelectOption } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

export interface Ga4Master {
  _id: string;
  type: string;
  name: string;
  value: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

@Component({
  selector: 'app-ga4-masters',
  standalone: true,
  imports: [
    FormsModule,
    VmsTableComponent,
    VmsModalComponent,
    VmsInputComponent,
    VmsSelectComponent,    VmsButtonComponent,
    VmsPaginationComponent,
    VmsToastComponent
  ],
  templateUrl: './ga4-pages.component.html',
  styleUrls: ['./ga4-pages.component.scss'],
})
export class Ga4MastersComponent implements OnInit, OnDestroy {
  title = 'GA4 Pages';

  // ---- table data ----
  /** Dataset for current page */
  allItems: TableRow[] = [];
  isLoading = false;

  /** Pagination state */
  paginator = { page: 1, pageSize: 10, total: 0 };

  /** Live search term bound to the input */
  searchTerm = '';

  /** Debounced search observable */
  private searchSubject = new Subject<string>();

  // ---- add/edit modal ----
  isEditModalOpen = false;
  selectedId: string | null = null;
  form: { name: string; value: string; isActive: VmsSelectOption | null } = this.getEmptyForm();
  formErrors: { name: string; value: string } = { name: '', value: '' };

  // ---- delete confirm modal ----
  isDeleteModalOpen = false;
  deleteTarget: Ga4Master | null = null;

  // ---- toast ----
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // ---- access ----
  editAccess = false;
  deleteAccess = false;

  // ---- static options ----
  readonly statusOptions: VmsSelectOption[] = [
    { id: 'true', itemName: 'Active' },
    { id: 'false', itemName: 'Inactive' },
  ];

  get tableActions(): { label: string; icon: string }[] {
    const actions: { label: string; icon: string }[] = [];
    if (this.editAccess) actions.push({ label: 'Edit', icon: 'edit' });
    if (this.deleteAccess) actions.push({ label: 'Delete', icon: 'delete' });
    return actions;
  }

  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();

  constructor(private readonly cd: ChangeDetectorRef) {}

  // --------------------------------------------------------
  // Lifecycle
  // --------------------------------------------------------

  ngOnInit(): void {
    this.isLoading = true;
    this.initAccessControl();
    this.fetchData();

    this.searchSubject
      .pipe(
        debounceTime(300),
        distinctUntilChanged(),
        takeUntil(this.destroy$),
      )
      .subscribe(() => {
        this.paginator.page = 1;
        this.fetchData();
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // --------------------------------------------------------
  // Access control
  // --------------------------------------------------------

  initAccessControl(): void {
    this.simpleAccessService
      .getData('Masters', 'Ga4 Pages')
      .pipe(takeUntil(this.destroy$))
      .subscribe((data) => {
        if (data?.access) {
          this.editAccess = data.access.includes('Edit');
          this.deleteAccess = data.access.includes('Delete');
        }
        this.cd.detectChanges();
      });
  }

  // --------------------------------------------------------
  // Data fetch — server-side paginated
  // --------------------------------------------------------

  fetchData(): void {
    this.isLoading = true;
    const params = [
      `type=event`,
      `page=${this.paginator.page}`,
      `pageSize=${this.paginator.pageSize}`,
    ];

    const term = this.searchTerm.trim();
    if (term) {
      params.push(`name=${encodeURIComponent(term)}`);
    }

    const url = `/api/ga4-masters?${params.join('&')}`;

    this.apiService.get(url).subscribe({
      next: (response: any) => {
        const rawItems: Ga4Master[] = response.data?.items || [];
        this.allItems = rawItems.map((item) => ({
          ...item,
          id: item._id,
          status: item.isActive ? 'Active' : 'Inactive',
        }));
        this.paginator.total = response.data?.pagination?.totalItems || 0;
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: () => {
        this.isLoading = false;
        this.showToastMessage('Failed to load records', 'error');
        this.cd.detectChanges();
      },
    });
  }

  // --------------------------------------------------------
  // Pagination
  // --------------------------------------------------------

  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchData();
  }

  onSearch(value?: string | number): void {
    if (value !== undefined) {
      this.searchTerm = String(value);
    }
    this.searchSubject.next(this.searchTerm);
  }

  // --------------------------------------------------------
  // Add / Edit modal
  // --------------------------------------------------------

  addNew(): void {
    if (!this.editAccess) return;
    this.selectedId = null;
    this.form = this.getEmptyForm();
    this.formErrors = { name: '', value: '' };
    this.isEditModalOpen = true;
  }

  onActionClicked(event: any): void {
    const label: string = event?.option?.label ?? '';
    const row: TableRow = event?.row;
    if (label === 'Edit') {
      this.openEditModal(row);
    } else if (label === 'Delete') {
      this.openDeleteModal(row);
    }
  }

  private openEditModal(row: TableRow): void {
    this.selectedId = (row['_id'] as string) || (row['id'] as string);
    this.formErrors = { name: '', value: '' };

    const isActiveRaw = row['isActive'];

    this.form = {
      name: (row['name'] as string) ?? '',
      value: (row['value'] as string) ?? '',
      isActive: isActiveRaw === false
        ? { id: 'false', itemName: 'Inactive' }
        : { id: 'true', itemName: 'Active' },
    };
    this.isEditModalOpen = true;
    this.cd.detectChanges();
  }

  onEditModalClose(): void {
    this.isEditModalOpen = false;
    this.selectedId = null;
  }

  // --------------------------------------------------------
  // Save (POST or PUT)
  // --------------------------------------------------------

  onSave(): void {
    const name = this.form.name?.trim() ?? '';
    const value = this.form.value?.trim() ?? '';
    let hasError = false;

    this.formErrors = { name: '', value: '' };

    if (!name) {
      this.formErrors.name = 'Name is required';
      hasError = true;
    } else if (name.length > 100) {
      this.formErrors.name = 'Name must not exceed 100 characters';
      hasError = true;
    }

    if (!value) {
      this.formErrors.value = 'Value is required';
      hasError = true;
    } else if (value.length > 100) {
      this.formErrors.value = 'Value must not exceed 100 characters';
      hasError = true;
    }

    if (hasError) return;

    const statusId = this.readOptionId(this.form.isActive);
    const payload = {
      type: 'event',
      name,
      value,
      isActive: statusId !== 'false',
    };

    if (this.selectedId) {
      this.apiService.put(`/api/ga4-masters/${this.selectedId}`, payload).subscribe({
        next: () => {
          this.isEditModalOpen = false;
          this.selectedId = null;
          this.fetchData();
          this.showToastMessage('Record updated successfully', 'success');
        },
        error: (err: any) => {
          const msg = err?.message ?? 'Failed to update record';
          this.showToastMessage(msg, 'error');
        },
      });
    } else {
      this.apiService.post('/api/ga4-masters', payload).subscribe({
        next: () => {
          this.isEditModalOpen = false;
          this.fetchData();
          this.showToastMessage('Record created successfully', 'success');
        },
        error: (err: any) => {
          const msg = err?.message ?? 'Failed to create record';
          this.showToastMessage(msg, 'error');
        },
      });
    }
  }

  // --------------------------------------------------------
  // Delete
  // --------------------------------------------------------

  private openDeleteModal(row: TableRow): void {
    if (!this.deleteAccess) return;
    this.deleteTarget = {
      _id: (row['_id'] as string) || (row['id'] as string),
      type: row['type'] as string,
      name: row['name'] as string,
      value: row['value'] as string,
      isActive: !!row['isActive'],
      createdAt: row['createdAt'] as string,
      updatedAt: row['updatedAt'] as string,
    };
    this.isDeleteModalOpen = true;
    this.cd.detectChanges();
  }

  confirmDelete(): void {
    if (!this.deleteTarget) return;
    const id = this.deleteTarget._id;

    this.apiService.delete(`/api/ga4-masters/${id}`).subscribe({
      next: () => {
        this.isDeleteModalOpen = false;
        this.deleteTarget = null;
        this.fetchData();
        this.showToastMessage('Record deleted successfully', 'success');
      },
      error: (err: any) => {
        const msg = err?.message ?? 'Failed to delete record';
        this.isDeleteModalOpen = false;
        this.deleteTarget = null;
        this.showToastMessage(msg, 'error');
      },
    });
  }

  onDeleteModalClose(): void {
    this.isDeleteModalOpen = false;
    this.deleteTarget = null;
  }

  // --------------------------------------------------------
  // Toast
  // --------------------------------------------------------

  onToastClosed(): void {
    this.showToast = false;
    this.cd.detectChanges();
  }

  resetFilters(): void {
    this.searchTerm = '';
    this.paginator.page = 1;
    this.fetchData();
  }

  private showToastMessage(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cd.detectChanges();
    }, 10);
  }

  // --------------------------------------------------------
  // Helpers
  // --------------------------------------------------------

  private getEmptyForm(): { name: string; value: string; isActive: VmsSelectOption | null } {
    return {
      name: '',
      value: '',
      isActive: { id: 'true', itemName: 'Active' },
    };
  }

  private readOptionId(option: VmsSelectOption | null | undefined): string {
    if (!option) return '';
    return typeof option === 'object' && 'id' in option ? String(option.id) : '';
  }
}
