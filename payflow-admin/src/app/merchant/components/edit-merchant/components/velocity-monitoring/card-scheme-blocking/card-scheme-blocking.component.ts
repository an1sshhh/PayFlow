import { Component, ChangeDetectorRef, inject, Input, Output, EventEmitter, OnInit, OnDestroy, OnChanges, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';

import { VmsButtonComponent } from '../../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsSpinnerComponent } from '../../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsTableComponent, TableColumn, TableRow, ActionOption } from '../../../../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsConfirmationDialogComponent, ConfirmationConfig } from '../../../../../../shared/components/notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component';
import { ApiService } from '../../../../../../shared/services/api.service';
import { SimpleAccessService } from '../../../../../../shared/services/simpleaccess.service';
import { ActivityLogService } from '../../../../../../shared/services/activity-log.service';

interface CardScheme {
  _id: string;
  name: string;
  regex: string;
  description: string;
}

@Component({
  selector: 'app-card-scheme-blocking',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    VmsButtonComponent,
    VmsSelectComponent,
    VmsSpinnerComponent,
    VmsTableComponent,
    VmsConfirmationDialogComponent,
  ],
  templateUrl: './card-scheme-blocking.component.html',
  styleUrls: ['./card-scheme-blocking.component.scss'],
})
export class CardSchemeBlockingComponent implements OnInit, OnDestroy, OnChanges {
  @Input() merchantId = '';
  @Input() merchantName = '';
  @Input() mode: 'add' | 'view' | 'edit' = 'add';
  @Input() editRow: any = null; // Row to edit (passed from view mode)

  @Output() onCancel = new EventEmitter<void>();
  @Output() onSave = new EventEmitter<{ status: boolean; message: string }>();
  @Output() onEdit = new EventEmitter<any>(); // Emit row to edit

  isLoading = false;
  isSaving = false;

  // Available schemes from global registry
  availableSchemes: VmsSelectOption[] = [];
  private schemeMap: Map<string, CardScheme> = new Map();

  // Add mode — multi-select + status dropdown
  selectedSchemes: VmsSelectOption[] = [];
  selectedStatus: VmsSelectOption | null = null;

  statusOptions: VmsSelectOption[] = [
    { id: 'allowed', itemName: 'Allow' },
    { id: 'blocked', itemName: 'Block' },
  ];

  // Edit mode — single scheme (disabled) + status dropdown
  editSchemeName = '';
  editSchemeId = '';
  editSelectedStatus: VmsSelectOption | null = null;

  // View mode — table data
  tableColumns: TableColumn[] = [
    { key: 'name', label: 'Scheme Name', type: 'text' },
    { key: 'status', label: 'Status', type: 'badge', badgeMapping: { colors: { 'Allowed': 'active', 'Blocked': 'inactive' } } },
  ];

  tableData: TableRow[] = [];
  tableOptions: ActionOption[] = [];

  // Confirmation dialog
  showDeleteConfirm = false;
  deleteConfirmConfig: ConfirmationConfig = {
    title: 'Remove Card Scheme',
    message: 'Are you sure you want to remove this card scheme from the configuration?',
    confirmText: 'Remove',
    cancelText: 'Cancel',
    type: 'warning',
    showIcon: true,
  };
  private pendingDeleteRow: any = null;

  // Access control
  editAccess = false;

  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly activityLog = inject(ActivityLogService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  ngOnInit(): void {
    this.initAccessControl();
    this.loadSchemes();
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Reload data whenever mode changes (ensures fresh data on every modal open)
    if (changes['mode'] && !changes['mode'].firstChange) {
      this.loadSchemes();
    }

    // Populate edit mode fields
    if (changes['editRow'] && this.editRow && this.mode === 'edit') {
      this.editSchemeName = this.editRow.name || '';
      this.editSchemeId = this.editRow.id || '';
      const currentStatus = this.editRow.listType === 'allowed' ? 'allowed' : 'blocked';
      this.editSelectedStatus = this.statusOptions.find(o => o.id === currentStatus) || null;
    }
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
      .getData('Merchant Management', 'Merchant List')
      .pipe(takeUntil(this.destroy$))
      .subscribe((data) => {
        if (data?.access) {
          this.editAccess = data.access.includes('Edit');
          if (this.editAccess) {
            this.tableOptions = [
              { label: 'Edit', icon: 'edit' },
              { label: 'Remove', icon: 'delete' },
            ];
          }
        }
        this.cdr.detectChanges();
      });
  }

  // --------------------------------------------------------
  // Data loading — always fetches fresh
  // --------------------------------------------------------

  loadSchemes(): void {
    if (!this.merchantId) return;
    this.isLoading = true;

    this.apiService.get('/api/card-schema-regex/active').subscribe({
      next: (response: any) => {
        const schemes: CardScheme[] = response.data || [];
        this.schemeMap.clear();

        this.availableSchemes = schemes.map((scheme) => {
          this.schemeMap.set(scheme._id, scheme);
          return {
            id: scheme._id,
            itemName: scheme.name,
          };
        });

        if (this.mode === 'view') {
          this.loadMerchantConfig();
        } else {
          this.isLoading = false;
          this.cdr.detectChanges();
        }
      },
      error: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      },
    });
  }

  private loadMerchantConfig(): void {
    this.apiService
      .get(`/api/merchant-card-scheme-config/${this.merchantId}`)
      .subscribe({
        next: (response: any) => {
          const config = response.data;
          this.tableData = [];

          if (config) {
            const allowedRows: TableRow[] = (config.allowed_schemes || [])
              .filter((s: any) => s && s._id)
              .map((s: any) => ({
                id: s._id,
                name: s.name,
                status: 'Allowed',
                listType: 'allowed',
              }));

            const blockedRows: TableRow[] = (config.blocked_schemes || [])
              .filter((s: any) => s && s._id)
              .map((s: any) => ({
                id: s._id,
                name: s.name,
                status: 'Blocked',
                listType: 'blocked',
              }));

            this.tableData = [...allowedRows, ...blockedRows];
          }

          this.isLoading = false;
          this.cdr.detectChanges();
        },
        error: () => {
          this.isLoading = false;
          this.cdr.detectChanges();
        },
      });
  }

  // --------------------------------------------------------
  // Add mode — selection handlers
  // --------------------------------------------------------

  onSchemeSelectionChange(selected: VmsSelectOption[]): void {
    this.selectedSchemes = selected || [];
    this.cdr.detectChanges();
  }

  onStatusSelectionChange(selected: any): void {
    this.selectedStatus = selected || null;
    this.cdr.detectChanges();
  }

  // --------------------------------------------------------
  // Edit mode — status change handler
  // --------------------------------------------------------

  onEditStatusChange(selected: any): void {
    this.editSelectedStatus = selected || null;
    this.cdr.detectChanges();
  }

  // --------------------------------------------------------
  // Save — Add schemes to allow/block list
  // --------------------------------------------------------

  onAdd(): void {
    if (!this.editAccess) return;
    if (!this.selectedSchemes.length || !this.selectedStatus) return;

    this.isSaving = true;

    const status = this.selectedStatus.id;
    const schemeIds = this.selectedSchemes.map((s) => s.id);

    this.apiService
      .get(`/api/merchant-card-scheme-config/${this.merchantId}`)
      .subscribe({
        next: (response: any) => {
          const config = response.data || {};
          let allowedIds: string[] = (config.allowed_schemes || []).map((s: any) => s._id).filter(Boolean);
          let blockedIds: string[] = (config.blocked_schemes || []).map((s: any) => s._id).filter(Boolean);

          if (status === 'allowed') {
            const newAllowed = new Set([...allowedIds, ...schemeIds]);
            blockedIds = blockedIds.filter((id) => !schemeIds.includes(id));
            allowedIds = Array.from(newAllowed);
          } else {
            const newBlocked = new Set([...blockedIds, ...schemeIds]);
            allowedIds = allowedIds.filter((id) => !schemeIds.includes(id));
            blockedIds = Array.from(newBlocked);
          }

          const payload = {
            merchant_id: this.merchantId,
            enabled: true,
            allowed_schemes: allowedIds,
            blocked_schemes: blockedIds,
          };

          this.apiService
            .post('/api/merchant-card-scheme-config/upsert', payload)
            .subscribe({
              next: (res: any) => {
                this.isSaving = false;
                this.selectedSchemes = [];
                this.selectedStatus = null;
                this.onSave.emit({
                  status: true,
                  message: res.message || 'Card scheme config saved successfully',
                });
                this.onCancel.emit();
                this.cdr.detectChanges();
              },
              error: (err: any) => {
                this.isSaving = false;
                this.onSave.emit({
                  status: false,
                  message: err?.message ?? 'Failed to save card scheme config',
                });
                this.cdr.detectChanges();
              },
            });
        },
        error: (err: any) => {
          this.isSaving = false;
          this.onSave.emit({
            status: false,
            message: err?.message ?? 'Failed to load current config',
          });
          this.cdr.detectChanges();
        },
      });
  }

  // --------------------------------------------------------
  // Save — Edit single scheme status
  // --------------------------------------------------------

  onEditSave(): void {
    if (!this.editAccess || !this.editSelectedStatus || !this.editSchemeId) return;

    this.isSaving = true;
    const newStatus = this.editSelectedStatus.id; // 'allowed' or 'blocked'

    this.apiService
      .get(`/api/merchant-card-scheme-config/${this.merchantId}`)
      .subscribe({
        next: (response: any) => {
          const config = response.data || {};
          let allowedIds: string[] = (config.allowed_schemes || []).map((s: any) => s._id).filter(Boolean);
          let blockedIds: string[] = (config.blocked_schemes || []).map((s: any) => s._id).filter(Boolean);

          // Remove from both lists first
          allowedIds = allowedIds.filter((id) => id !== this.editSchemeId);
          blockedIds = blockedIds.filter((id) => id !== this.editSchemeId);

          // Add to the selected list
          if (newStatus === 'allowed') {
            allowedIds.push(this.editSchemeId);
          } else {
            blockedIds.push(this.editSchemeId);
          }

          const payload = {
            merchant_id: this.merchantId,
            enabled: config.enabled ?? true,
            allowed_schemes: allowedIds,
            blocked_schemes: blockedIds,
          };

          this.apiService
            .post('/api/merchant-card-scheme-config/upsert', payload)
            .subscribe({
              next: (res: any) => {
                this.isSaving = false;
                this.onSave.emit({
                  status: true,
                  message: 'Card scheme status updated successfully',
                });
                this.onCancel.emit();
                this.cdr.detectChanges();
              },
              error: (err: any) => {
                this.isSaving = false;
                this.onSave.emit({
                  status: false,
                  message: err?.message ?? 'Failed to update card scheme status',
                });
                this.cdr.detectChanges();
              },
            });
        },
        error: () => {
          this.isSaving = false;
          this.cdr.detectChanges();
        },
      });
  }

  // --------------------------------------------------------
  // View mode — table actions
  // --------------------------------------------------------

  onTableAction(event: any): void {
    if (event?.option?.label === 'Edit') {
      this.onEdit.emit(event.row);
    } else if (event?.option?.label === 'Remove') {
      this.pendingDeleteRow = event.row;
      this.deleteConfirmConfig = {
        ...this.deleteConfirmConfig,
        message: `Are you sure you want to remove "${event.row.name}" from the ${event.row.listType} list?`,
      };
      this.showDeleteConfirm = true;
      this.cdr.detectChanges();
    }
  }

  onConfirmDelete(): void {
    this.showDeleteConfirm = false;
    if (this.pendingDeleteRow) {
      this.removeScheme(this.pendingDeleteRow);
      this.pendingDeleteRow = null;
    }
  }

  onCancelDelete(): void {
    this.showDeleteConfirm = false;
    this.pendingDeleteRow = null;
    this.cdr.detectChanges();
  }

  private removeScheme(row: any): void {
    if (!this.editAccess) return;

    this.isLoading = true;

    this.apiService
      .get(`/api/merchant-card-scheme-config/${this.merchantId}`)
      .subscribe({
        next: (response: any) => {
          const config = response.data || {};
          let allowedIds: string[] = (config.allowed_schemes || []).map((s: any) => s._id).filter(Boolean);
          let blockedIds: string[] = (config.blocked_schemes || []).map((s: any) => s._id).filter(Boolean);

          if (row.listType === 'allowed') {
            allowedIds = allowedIds.filter((id) => id !== row.id);
          } else {
            blockedIds = blockedIds.filter((id) => id !== row.id);
          }

          const payload = {
            merchant_id: this.merchantId,
            enabled: config.enabled ?? true,
            allowed_schemes: allowedIds,
            blocked_schemes: blockedIds,
          };

          this.apiService
            .post('/api/merchant-card-scheme-config/upsert', payload)
            .subscribe({
              next: () => {
                this.onSave.emit({
                  status: true,
                  message: 'Scheme removed successfully',
                });
                this.loadMerchantConfig();
              },
              error: () => {
                this.isLoading = false;
                this.onSave.emit({
                  status: false,
                  message: 'Failed to remove scheme',
                });
                this.cdr.detectChanges();
              },
            });
        },
        error: () => {
          this.isLoading = false;
          this.cdr.detectChanges();
        },
      });
  }

  // --------------------------------------------------------
  // Cancel
  // --------------------------------------------------------

  cancel(): void {
    this.onCancel.emit();
  }

  /**
   * Export card schemes as CSV
   */
  exportCardSchemesAsCSV(): void {
    if (!this.tableData || this.tableData.length === 0) {
      this.onSave.emit({
        status: false,
        message: 'No card schemes to export',
      });
      return;
    }

    try {
      // Build CSV content with headers
      let csvContent = '"Scheme Name","Status"\n';

      this.tableData.forEach((row) => {
        const cells = [
          this.escapeCSV(String(row['name'] || '')),
          this.escapeCSV(String(row['status'] || '')),
        ];
        csvContent += cells.join(',') + '\n';
      });

      const timestamp = new Date()
        .toISOString()
        .replace(/[:.]/g, '-')
        .slice(0, -5);
      const prefix = this.merchantName ? `${this.merchantName.replace(/\s+/g, '_')}-` : '';
      const fileName = `${prefix}card-schemes-export-${timestamp}.csv`;
      this.downloadCSVFile(csvContent, fileName);

      // Record the export in the admin activity log (fire-and-forget). The page
      // label is stamped by the AuthInterceptor (x-activity-page header).
      this.activityLog.logExport({
        module_name: 'Card Scheme Blocking',
        action_description: 'Exported card scheme configuration',
        module_id: this.merchantId,
        merchant_id: this.merchantId,
        record_count: this.tableData.length,
        file_name: fileName,
      });

      this.onSave.emit({
        status: true,
        message: 'Card schemes exported successfully',
      });
    } catch (error) {
      console.error('Error exporting card schemes as CSV:', error);
      this.onSave.emit({
        status: false,
        message: 'Failed to export card schemes',
      });
    }
  }

  /**
   * Trigger a browser download for the given CSV content.
   */
  private downloadCSVFile(csvContent: string, fileName: string): void {
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);

    link.setAttribute('href', url);
    link.setAttribute('download', fileName);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  /**
   * Escape CSV field values (handle quotes and commas)
   */
  private escapeCSV(value: string): string {
    if (!value) return '""';
    const escaped = value.replace(/"/g, '""');
    return `"${escaped}"`;
  }
}
