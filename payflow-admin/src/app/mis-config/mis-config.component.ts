import { Component, OnInit, inject, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { MisConfigService } from './mis-config.service';
import { MisConfig, ApiResponse } from './mis-config.model';
import { VmsTableComponent, TableColumn, TableRow, ActionOption } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent, VmsSelectOption } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsSpinnerComponent } from '../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';

@Component({
  selector: 'app-mis-config',
  standalone: true,
  imports: [
    CommonModule,
    VmsTableComponent,
    VmsButtonComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsSpinnerComponent,
    VmsModalComponent,
    VmsToastComponent,
    VmsPaginationComponent
  ],
  templateUrl: './mis-config.component.html',
  styleUrls: ['./mis-config.component.scss']
})
export class MisConfigComponent implements OnInit {
  private readonly misConfigService = inject(MisConfigService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);

  misConfigs: MisConfig[] = [];
  tableData: TableRow[] = [];
  isLoading = false;
  isDeleting = false;

  // Filters
  searchTitle = '';
  selectedFilterStatus: VmsSelectOption | null = null;
  statusOptions = [
    { id: 'all', itemName: '-- All --' },
    { id: true, itemName: 'Active' },
    { id: false, itemName: 'Inactive' }
  ];

  // Pagination
  currentPage = 1;
  pageSize = 10;
  totalRecords = 0;

  // View modal
  isViewModalOpen = false;
  viewRowData: MisConfig | null = null;
  isViewLoading = false;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  tableColumns: TableColumn[] = [
    { key: 'title', label: 'TITLE' },
    { key: 'fieldSeparation', label: 'FIELD SEPARATION' },
    { key: 'fileType', label: 'FILE TYPE' },
    {
      key: 'status',
      label: 'STATUS',
      type: 'badge',
      badgeMapping: {
        colors: {
          Active: 'active',
          Inactive: 'inactive'
        }
      }
    }
  ];

  tableOptions: ActionOption[] = [
    { label: 'View', icon: 'view' },
    { label: 'Edit', icon: 'edit' },
    { label: 'Copy', icon: 'copy' },
    { label: 'Delete', icon: 'delete' }
  ];

  ngOnInit(): void {
    this.loadMisConfigs();
  }

  loadMisConfigs(): void {
    this.isLoading = true;
    const filters: Record<string, string | boolean> = {};
    if (this.searchTitle?.trim()) {
      filters['title'] = this.searchTitle.trim();
    }
    if (this.selectedFilterStatus && this.selectedFilterStatus.id !== 'all') {
      filters['status'] = this.selectedFilterStatus.id;
    }

    this.misConfigService.list(this.currentPage, this.pageSize, filters).subscribe({
      next: (response: ApiResponse<MisConfig[]>) => {
        this.isLoading = false;
        if (response.status && response.data) {
          this.misConfigs = response.data;
          this.tableData = response.data.map(config => ({
            id: config._id || '',
            ...config,
            status: config.status ? 'Active' : 'Inactive'
          })) as unknown as TableRow[];
          this.totalRecords = response.pagination?.totalItems || 0;
        } else {
          this.misConfigs = [];
          this.tableData = [];
          this.totalRecords = 0;
          this.showToast_internal(response.message || 'Failed to load MIS Configurations', 'error');
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.isLoading = false;
        this.misConfigs = [];
        this.tableData = [];
        this.totalRecords = 0;
        console.error('Error loading MIS Configs:', error);
        this.showToast_internal('Failed to load MIS Configurations', 'error');
        this.cdr.markForCheck();
      }
    });
  }

  onSearchChange(value: string | number): void {
    this.searchTitle = String(value ?? '');
  }

  search(): void {
    this.currentPage = 1;
    this.loadMisConfigs();
  }

  resetFilters(): void {
    this.searchTitle = '';
    this.selectedFilterStatus = null;
    this.currentPage = 1;
    this.loadMisConfigs();
  }

  onFilterStatusChange(event: VmsSelectOption | null): void {
    this.selectedFilterStatus = event;
    this.currentPage = 1;
    this.loadMisConfigs();
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.currentPage = event.page;
    this.pageSize = event.pageSize;
    this.loadMisConfigs();
  }

  addNew(): void {
    this.router.navigate(['/mis-config/add']);
  }

  onTableAction(event: { option: ActionOption; row: TableRow }): void {
    const config = event.row as unknown as MisConfig;
    switch (event.option.label) {
      case 'View':
        this.viewDetails(config);
        break;
      case 'Edit':
        this.router.navigate(['/mis-config/edit', config._id]);
        break;
      case 'Copy':
        this.copyConfig(config);
        break;
      case 'Delete':
        this.deleteConfig(config);
        break;
      default:
        break;
    }
  }

  viewDetails(config: MisConfig): void {
    this.isViewLoading = true;
    this.isViewModalOpen = true;
    this.misConfigService.getById(config._id!).subscribe({
      next: (response: ApiResponse<MisConfig>) => {
        this.isViewLoading = false;
        if (response.status && response.data) {
          this.viewRowData = response.data;
        } else {
          this.viewRowData = config;
          this.showToast_internal(response.message || 'Failed to load MIS Configuration details', 'error');
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.isViewLoading = false;
        this.viewRowData = config;
        console.error('Error loading MIS Config detail:', error);
        this.cdr.markForCheck();
      }
    });
  }

  closeViewModal(): void {
    this.isViewModalOpen = false;
    this.viewRowData = null;
    this.merchantsExpanded = false;
  }

  merchantsExpanded = false;
  private readonly MERCHANT_PREVIEW_COUNT = 8;

  private merchantDisplayNames(): string[] {
    return (this.viewRowData?.merchants || []).map(m => m.name || m.mid || m.merchantId);
  }

  visibleMerchantNames(): string[] {
    const names = this.merchantDisplayNames();
    return this.merchantsExpanded ? names : names.slice(0, this.MERCHANT_PREVIEW_COUNT);
  }

  hiddenMerchantCount(): number {
    return Math.max(0, this.merchantDisplayNames().length - this.MERCHANT_PREVIEW_COUNT);
  }

  toggleMerchantsExpanded(): void {
    this.merchantsExpanded = !this.merchantsExpanded;
  }

  copyConfig(config: MisConfig): void {
    this.isDeleting = true;
    this.misConfigService.copy(config._id!).subscribe({
      next: (response: ApiResponse<MisConfig>) => {
        this.isDeleting = false;
        if (response.status) {
          this.showToast_internal('MIS Configuration copied successfully', 'success');
          this.loadMisConfigs();
        } else {
          this.showToast_internal(response.message || 'Failed to copy MIS Configuration', 'error');
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.isDeleting = false;
        console.error('Error copying MIS Config:', error);
        this.showToast_internal('Failed to copy MIS Configuration', 'error');
        this.cdr.markForCheck();
      }
    });
  }

  deleteConfig(config: MisConfig): void {
    if (!confirm(`Are you sure you want to delete "${config.title}"?`)) {
      return;
    }
    this.isDeleting = true;
    this.misConfigService.delete(config._id!).subscribe({
      next: (response: ApiResponse<MisConfig>) => {
        this.isDeleting = false;
        if (response.status) {
          this.showToast_internal('MIS Configuration deleted successfully', 'success');
          this.loadMisConfigs();
        } else {
          this.showToast_internal(response.message || 'Failed to delete MIS Configuration', 'error');
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.isDeleting = false;
        console.error('Error deleting MIS Config:', error);
        this.showToast_internal('Failed to delete MIS Configuration', 'error');
        this.cdr.markForCheck();
      }
    });
  }

  private showToast_internal(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.markForCheck();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }
}