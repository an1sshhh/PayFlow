import { Component, ChangeDetectorRef, inject, OnInit, OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';

import {
  PfButtonComponent, PfConfirmationDialogComponent, PfInputComponent, PfModalComponent, PfSelectComponent, PfTableComponent, PfToastComponent,
  type ActionOption, type ConfirmationConfig, type PfSelectOption, type TableColumn, type TableRow,
  PfFilterPillsComponent, type PfPillFilter, type PfPillChoice,
} from '../ui';
import { ApiService } from '../shared/services/api.service';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

export interface CardSchemaRegex {
  _id: string;
  name: string;
  regex: string;
  status: string;
  description: string;
  created_by: string;
  created_by_name: string;
  updated_by: string;
  updated_by_name: string;
  createdAt: string;
  updatedAt: string;
}

@Component({
  selector: 'app-card-schema-registry',
  standalone: true,
  imports: [
    FormsModule, PfFilterPillsComponent, PfButtonComponent, PfConfirmationDialogComponent, PfInputComponent, PfModalComponent, PfSelectComponent,
    PfTableComponent, PfToastComponent,
  ],
  templateUrl: './card-schema-registry.component.html',
  styleUrls: ['./card-schema-registry.component.scss'],
})
export class CardSchemaRegistryComponent implements OnInit, OnDestroy {
  readonly columns: TableColumn[] = [
    { key: 'name', label: 'Scheme name', card: 'title' },
    { key: 'regex', label: 'Regex pattern', card: 'summary' },
    { key: 'description', label: 'Description', card: 'detail' },
    { key: 'status', label: 'Status', type: 'badge' },
  ];

  // ---- table data ----
  allItems: TableRow[] = [];
  isLoading = false;

  /** Text looked for in the name and the pattern */
  searchTerm = '';

  /** Status filter */
  statusFilter: PfSelectOption | null = null;

  /** Filtered view of allItems — what the table actually renders */
  filteredItems: TableRow[] = [];

  /** What the filter pills show */
  filterValues: { status: PfPillChoice; search: string } = { status: '', search: '' };

  /** Call after the entries or a filter changed. */
  private updateList(): void {
    this.filterValues = { status: this.readOptionId(this.statusFilter), search: this.searchTerm };
    this.filteredItems = this.matchingItems();
  }

  private matchingItems(): TableRow[] {
    let items = this.allItems;

    const term = this.searchTerm.trim().toLowerCase();
    if (term) {
      items = items.filter(
        (row) =>
          String(row['name'] ?? '').toLowerCase().includes(term) ||
          String(row['regex'] ?? '').toLowerCase().includes(term)
      );
    }

    const statusId = this.readOptionId(this.statusFilter);
    if (statusId && statusId !== 'all') {
      items = items.filter((row) => row['status_raw'] === statusId);
    }

    return items;
  }

  // ---- add/edit modal ----
  isEditModalOpen = false;
  selectedId: string | null = null;
  form: {
    name: string;
    regex: string;
    description: string;
    status: PfSelectOption | null;
  } = this.getEmptyForm();
  formErrors: { name: string; regex: string; description: string } = {
    name: '',
    regex: '',
    description: '',
  };

  // ---- delete confirm modal ----
  isDeleteModalOpen = false;
  deleteTarget: CardSchemaRegex | null = null;
  deleteConfig: ConfirmationConfig = {};

  // ---- toast ----
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // ---- access ----
  editAccess = false;
  deleteAccess = false;

  // ---- static options ----
  readonly statusOptions: PfSelectOption[] = [
    { id: 'active', itemName: 'Active' },
    { id: 'inactive', itemName: 'Inactive' },
  ];

  readonly filterFields: PfPillFilter[] = [
    { key: 'status', label: 'Status', options: [
      { id: 'active', itemName: 'Active' },
      { id: 'inactive', itemName: 'Inactive' },
    ] },
    { key: 'search', label: 'Name or pattern' },
  ];

  onFilter({ key, value }: { key: string; value: PfPillChoice }): void {
    if (key === 'search') this.searchTerm = String(value);
    else this.statusFilter = typeof value === 'object' ? value : null;
    this.updateList();
  }

  tableActions: ActionOption[] = [];

  private updateTableActions(): void {
    this.tableActions = [
      ...(this.editAccess ? [{ label: 'Edit', icon: 'edit' }] : []),
      ...(this.deleteAccess ? [{ label: 'Delete', icon: 'delete' }] : []),
    ];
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
      .getData('Masters', 'Card Schema Registry')
      .pipe(takeUntil(this.destroy$))
      .subscribe((data) => {
        if (data?.access) {
          this.editAccess = data.access.includes('Edit');
          this.deleteAccess = data.access.includes('Delete');
          this.updateTableActions();
        }
        this.cd.detectChanges();
      });
  }

  // --------------------------------------------------------
  // Data fetch
  // --------------------------------------------------------

  fetchData(): void {
    this.isLoading = true;
    const payload = {
      page: 1,
      pagesize: 1000,
      sortby: 'name',
      sortdirection: 1,
      filters: {},
    };

    this.apiService.post('/api/card-schema-regex/list', payload).subscribe({
      next: (response: any) => {
        const rawItems: CardSchemaRegex[] = response.data || [];
        this.allItems = rawItems.map((item) => ({
          ...item,
          id: item._id,
          status_raw: item.status,
          status: item.status === 'active' ? 'Active' : 'Inactive',
        }));
        this.updateList();
        this.isLoading = false;
        this.cd.detectChanges();
      },
      error: () => {
        this.isLoading = false;
        this.showToastMessage('Failed to load card schema entries', 'error');
        this.cd.detectChanges();
      },
    });
  }

  // --------------------------------------------------------
  // Add / Edit modal
  // --------------------------------------------------------

  addNew(): void {
    if (!this.editAccess) return;
    this.selectedId = null;
    this.form = this.getEmptyForm();
    this.formErrors = { name: '', regex: '', description: '' };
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
    this.formErrors = { name: '', regex: '', description: '' };

    const statusRaw = row['status_raw'] as string;

    this.form = {
      name: (row['name'] as string) ?? '',
      regex: (row['regex'] as string) ?? '',
      description: (row['description'] as string) ?? '',
      status: statusRaw === 'inactive'
        ? { id: 'inactive', itemName: 'Inactive' }
        : { id: 'active', itemName: 'Active' },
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
    const regex = this.form.regex?.trim() ?? '';
    const description = this.form.description?.trim() ?? '';
    let hasError = false;

    this.formErrors = { name: '', regex: '', description: '' };

    if (!name) {
      this.formErrors.name = 'Name is required';
      hasError = true;
    } else if (name.length > 100) {
      this.formErrors.name = 'Name must not exceed 100 characters';
      hasError = true;
    }

    if (!regex) {
      this.formErrors.regex = 'Regex pattern is required';
      hasError = true;
    } else {
      // Validate regex
      try {
        new RegExp(regex);
      } catch {
        this.formErrors.regex = 'Invalid regex pattern';
        hasError = true;
      }
    }

    if (hasError) return;

    const statusId = this.readOptionId(this.form.status);
    const payload = {
      name,
      regex,
      description,
      status: statusId || 'active',
    };

    if (this.selectedId) {
      this.apiService.put(`/api/card-schema-regex/${this.selectedId}`, payload).subscribe({
        next: () => {
          this.isEditModalOpen = false;
          this.selectedId = null;
          this.fetchData();
          this.showToastMessage('Card schema updated successfully', 'success');
        },
        error: (err: any) => {
          const msg = err?.message ?? 'Failed to update card schema';
          this.showToastMessage(msg, 'error');
        },
      });
    } else {
      this.apiService.post('/api/card-schema-regex/create', payload).subscribe({
        next: () => {
          this.isEditModalOpen = false;
          this.fetchData();
          this.showToastMessage('Card schema created successfully', 'success');
        },
        error: (err: any) => {
          const msg = err?.message ?? 'Failed to create card schema';
          this.showToastMessage(msg, 'error');
        },
      });
    }
  }

  // --------------------------------------------------------
  // Delete (soft delete)
  // --------------------------------------------------------

  private openDeleteModal(row: TableRow): void {
    if (!this.deleteAccess) return;
    this.deleteTarget = {
      _id: (row['_id'] as string) || (row['id'] as string),
      name: row['name'] as string,
      regex: row['regex'] as string,
      status: row['status_raw'] as string,
      description: row['description'] as string,
      created_by: row['created_by'] as string,
      created_by_name: row['created_by_name'] as string,
      updated_by: row['updated_by'] as string,
      updated_by_name: row['updated_by_name'] as string,
      createdAt: row['createdAt'] as string,
      updatedAt: row['updatedAt'] as string,
    };
    this.deleteConfig = {
      title: 'Deactivate card schema',
      message: `Are you sure you want to deactivate ${this.deleteTarget.name}? This will hide it from merchant configurations.`,
      confirmText: 'Deactivate',
      type: 'warning',
    };
    this.isDeleteModalOpen = true;
    this.cd.detectChanges();
  }

  confirmDelete(): void {
    if (!this.deleteTarget) return;
    const id = this.deleteTarget._id;

    this.apiService.delete(`/api/card-schema-regex/${id}`).subscribe({
      next: () => {
        this.isDeleteModalOpen = false;
        this.deleteTarget = null;
        this.fetchData();
        this.showToastMessage('Card schema deactivated successfully', 'success');
      },
      error: (err: any) => {
        const msg = err?.message ?? 'Failed to deactivate card schema';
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

  private getEmptyForm(): {
    name: string;
    regex: string;
    description: string;
    status: PfSelectOption | null;
  } {
    return {
      name: '',
      regex: '',
      description: '',
      status: { id: 'active', itemName: 'Active' },
    };
  }

  resetFilters(): void {
    this.searchTerm = '';
    this.statusFilter = null;
    this.updateList();
    this.cd.detectChanges();
  }

  private readOptionId(option: PfSelectOption | null | undefined): string {
    if (!option) return '';
    return typeof option === 'object' && 'id' in option ? String(option.id) : '';
  }
}
