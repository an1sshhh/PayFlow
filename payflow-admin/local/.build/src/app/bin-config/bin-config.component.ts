import { Component, OnInit, OnDestroy, ChangeDetectorRef, inject ,ViewChild} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import { VmsTableComponent, TableColumn, ActionOption } from '../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { binSpansOverlap } from '../shared/utils/bin-span';
import { VmsModalComponent } from '../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsSelectComponent, VmsSelectOption } from '../shared/components/forms-components/vms-select/vms-select.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsSpinnerComponent } from '../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsFileUploadComponent } from '../shared/components/forms-components/vms-file-upload/vms-file-upload.component';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';
import { BinConfigService } from './bin-config.service';
import { VmsCardComponent } from '../shared/components/layout-components/vms-card/vms-card.component';
import { BulkBinUploadComponent } from './components/bulk-bin-upload/bulk-bin-upload.component';

@Component({
  selector: 'app-bin-config',
  standalone: true,
  imports: [
    FormsModule,
    VmsTableComponent,
    VmsPaginationComponent,
    VmsButtonComponent,
    VmsModalComponent,
    VmsSelectComponent,
    VmsInputComponent,
    VmsToastComponent,
    VmsCardComponent,
    VmsSpinnerComponent,
    VmsFileUploadComponent,
    BulkBinUploadComponent
  ],
  templateUrl: './bin-config.component.html',
  styleUrl: './bin-config.component.scss'
})
export class BinConfigComponent implements OnInit, OnDestroy {
  private readonly binConfigService = inject(BinConfigService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly destroy$ = new Subject<void>();

  @ViewChild('merchantSelect') merchantSelectRef!: VmsSelectComponent;
  @ViewChild('statusSelect') statusSelectRef!: VmsSelectComponent;
  @ViewChild('cardTypeSelect') cardTypeSelectRef!: VmsSelectComponent;

  // ─── Data ─────────────────────────────────────────────────────────────
  originalDataList: any[] = [];
  datalist: any[] = [];
  paginatedDataList: any[] = [];
  isLoading = false;
  isDeleting = false;
  isSaving = false;

  // Full merchant monitoring object (kept in sync for writes)
  merchantMonitoring: any = {};

  // Form merchant (used inside create modal)
  formMerchantId = '';
  formMerchantName = '';

  // ─── Pagination (client-side, same as velocity) ───────────────────────
  currentPage = 1;
  pageSize = 10;
  totalRecords = 0;

  // ─── Table columns (same as velocity view-rules for restrictbinrange) ─
  columns: TableColumn[] = [
    { key: 'merchant_name', label: 'Merchant' },
    { key: 'from', label: 'From' },
    { key: 'to', label: 'To' },
    { key: 'cardType', label: 'Card Type' },
    { key: 'scheme', label: 'Scheme' },
    { key: 'type', label: 'Type' },
    {
      key: 'status', label: 'Status', type: 'badge',
      badgeMapping: {
        colors: {
          'Allow': 'active',
          'Block': 'rejected',
          'Inactive': 'orange'
        }
      }
    },
    { key: 'description', label: 'Description' }
  ];

  tableOptions: ActionOption[] = [
    { label: 'Edit', binding: ['id'], icon: 'edit' },
    { label: 'Delete', binding: ['id'], icon: 'delete' }
  ];

  // ─── Filters ──────────────────────────────────────────────────────────
  searchTerm = '';
  selectedMerchantId = '';
  selectedMerchantName = '';
  selectedFilterMerchant: VmsSelectOption | null = null;
  selectedFilterStatus: VmsSelectOption | null = null;
  selectedFilterCardType: VmsSelectOption | null = null;

  filterStatusOptions: VmsSelectOption[] = [
    { id: 'Allow', itemName: 'Allow' },
    { id: 'Block', itemName: 'Block' },
    { id: 'Inactive', itemName: 'Inactive' }
  ];

  filterCardTypeOptions: VmsSelectOption[] = [
    { id: 'POINT', itemName: 'POINT' },
    { id: 'CASH', itemName: 'CASH' }
  ];

  // ─── Merchants ────────────────────────────────────────────────────────
  merchants: any[] = [];
  merchantOptions: VmsSelectOption[] = [];

  // ─── Add/Edit Modal ───────────────────────────────────────────────────
  isCreateModalOpen = false;
  isEditModalOpen = false;
  modalError = '';
  activeCreateTab: 'manual' | 'bulk' = 'manual';

  // A BIN may never be configured twice for the SAME merchant, as a single entry
  // or inside a range. BINs are scoped per merchant, so a different merchant may
  // configure the same BIN freely. Applies to merchants on the new BIN config only.
  private readonly BIN_OVERLAP_RANGE_ERROR =
    'BIN already exists. Please enter a BIN that is not already configured in an existing BIN Range.';
  private readonly BIN_OVERLAP_SINGLE_ERROR =
    'BIN already exists. Please enter a BIN that is not already configured in the System.';

  // Form fields (same as velocity add-rule)
  binFrom = '';
  binTo = '';
  binFromError = '';
  binToError = '';
  binCardType: any = { id: '', itemName: '' };
  binSchema: any = { id: '', itemName: '' };
  binType: any = { id: '', itemName: '' };
  binStatus: any = { id: false, itemName: 'Block' };
  binDescription = '';

  // Edit state
  editData: any = null;
  originalFrom = '';

  // ─── Form dropdown options (same as velocity) ─────────────────────────
  statusOptions: VmsSelectOption[] = [
    { id: true, itemName: 'Allow' },
    { id: false, itemName: 'Block' },
    { id: 'inactive', itemName: 'Inactive' }
  ];

  binTypeOptions: VmsSelectOption[] = [
    { id: 'Credit', itemName: 'Credit' },
    { id: 'Debit', itemName: 'Debit' }
  ];

  binSchemaOptions: VmsSelectOption[] = [
    { id: 'Visa', itemName: 'Visa' },
    { id: 'MasterCard', itemName: 'MasterCard' }
  ];

  binCardTypeOptions: VmsSelectOption[] = [
    { id: 'POINT', itemName: 'POINT' },
    { id: 'CASH', itemName: 'CASH' }
  ];

  // ─── Toast ────────────────────────────────────────────────────────────
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // ─── Bulk Upload ──────────────────────────────────────────────────────
  isBulkUploadModalOpen = false;
  bulkMerchantId = '';
  bulkFileName = '';
  bulkFile: File | null = null;
  bulkUploadStatus: 'idle' | 'uploading' | 'success' | 'error' = 'idle';
  bulkUploadProgress = 0;
  bulkUploadError = '';
  bulkUploadResult: any = null;

  // ─── Access ───────────────────────────────────────────────────────────
  editAccess = false;

  ngOnInit(): void {
    this.loadMerchants();
    this.simpleAccessService.getData('Masters', 'BIN Configuration')
      .pipe(takeUntil(this.destroy$))
      .subscribe(data => {
        if (data?.access?.includes('Edit')) {
          this.editAccess = true;
        }
        this.cdr.detectChanges();
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ─── Data Loading ─────────────────────────────────────────────────────

  loadMerchants(): void {
    this.binConfigService.getMerchants().subscribe({
      next: (res: any) => {
        const merchantData = res?.data || [];
        this.merchants = Array.isArray(merchantData) ? merchantData : [];
        this.merchantOptions = this.merchants.map((m: any) => ({
          id: m._id,
          itemName: m.mid ? `${m.name} (${m.mid})` : m.name
        }));
        this.cdr.detectChanges();
        // Load all data on init (server-side paginated)
        this.loadBinRules();
      },
      error: () => {
        this.showErrorToast('Failed to load merchant list');
      }
    });
  }

  /**
   * Load BIN rules using the server-side paginated /bin-config/list endpoint.
   * This efficiently fetches data for all merchants in one call.
   */
  loadBinRules(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    const filters: Record<string, any> = {};
    if (this.selectedMerchantId) {
      filters['merchant_id'] = this.selectedMerchantId;
    }
    if (this.selectedFilterStatus?.id) {
      // Map display status to backend status
      const statusMap: Record<string, string> = { 'Allow': 'active', 'Block': 'blocked', 'Inactive': 'inactive' };
      filters['status'] = statusMap[this.selectedFilterStatus.id as string] || this.selectedFilterStatus.id;
    }
    if (this.selectedFilterCardType?.id) {
      filters['card_type'] = this.selectedFilterCardType.id;
    }

    this.binConfigService.listBinRules({
      page: this.currentPage,
      pagesize: this.pageSize,
      sortby: 'createdAt',
      sortdirection: -1,
      filters
    }).subscribe({
      next: (res: any) => {
        const responseData = res?.data || {};
        const items = responseData.items || [];
        const pagination = responseData.pagination || {};

        this.datalist = items.map((item: any, idx: number) => ({
          id: idx + 1,
          from: item.from || '',
          to: item.to || '',
          cardType: item.cardType || '',
          scheme: item.scheme || '',
          type: item.type || '',
          status: this.normalizeStatusForDisplay(item.status),
          description: item.description || '',
          merchant_name: item.merchant_name
            ? (item.merchant_mid ? `${item.merchant_name} (${item.merchant_mid})` : item.merchant_name)
            : 'N/A',
          merchant_id: item.merchant_id,
          fullData: {
            from: item.from || '',
            to: item.to || '',
            status: item.status,
            cardType: item.cardType || '',
            scheme: item.scheme || '',
            type: item.type || '',
            description: item.description || ''
          }
        }));

        // Keep the search term applied now that the input stays visible across reloads
        this.applyFilters();
        this.totalRecords = pagination.totalItems || 0;
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: () => {
        this.isLoading = false;
        this.showErrorToast('Failed to load BIN rules');
        this.cdr.detectChanges();
      }
    });
  }

  /**
   * Load BIN ranges from merchant.monitoring.restrictbinrange
   * — used only for single-merchant view when filtering.
   */
  loadBinRanges(): void {
    this.loadBinRules();
  }

  // ─── Status Normalization (same as velocity view-rules) ───────────────

  private normalizeStatusForDisplay(status: any): string {
    if (status === 'inactive' || status === 'Inactive') return 'Inactive';
    if (status === true || status === 'active' || status === 'Allow') return 'Allow';
    return 'Block'; // false, 'blocked', 'Block', or anything else
  }

  // ─── Filters & Search (client-side, same as velocity) ─────────────────

  onFilterMerchantChange(option: VmsSelectOption): void {
    this.selectedMerchantId = option?.id?.toString() || '';
    this.selectedMerchantName = option?.itemName || '';
    this.selectedFilterMerchant = option || null;
    if (this.merchantSelectRef) {
      this.merchantSelectRef.searchTerm = '';
    }
    this.currentPage = 1;
    this.loadBinRules();
  }

  onFilterStatusChange(option: VmsSelectOption): void {
    this.selectedFilterStatus = option || null;
    this.currentPage = 1;
    this.loadBinRules();
  }

  onFilterCardTypeChange(option: VmsSelectOption): void {
    this.selectedFilterCardType = option || null;
    this.currentPage = 1;
    this.loadBinRules();
  }

  onSearchChange(term: string | number): void {
    this.searchTerm = String(term ?? '');
    this.currentPage = 1;
    this.applyFilters();
    this.cdr.detectChanges();
  }

  resetFilters(): void {
    this.selectedMerchantId = '';
    this.selectedMerchantName = '';
    this.selectedFilterMerchant = null;
    this.selectedFilterStatus = null;
    this.selectedFilterCardType = null;
    this.searchTerm = '';
    this.currentPage = 1;

    if (this.merchantSelectRef) {
      this.merchantSelectRef.searchTerm = '';
      this.merchantSelectRef.selected = null;
    }
    if (this.statusSelectRef) {
      this.statusSelectRef.searchTerm = '';
      this.statusSelectRef.selected = null;
    }
    if (this.cardTypeSelectRef) {
      this.cardTypeSelectRef.searchTerm = '';
      this.cardTypeSelectRef.selected = null;
    }

    this.cdr.detectChanges();
    this.loadBinRules();
  }

  private applyFilters(): void {
    // Client-side search filter on the current page's data
    const term = this.searchTerm.trim().toLowerCase();
    if (term) {
      this.paginatedDataList = this.datalist.filter(item =>
        (item.from || '').toLowerCase().includes(term) ||
        (item.to || '').toLowerCase().includes(term)
      );
    } else {
      this.paginatedDataList = this.datalist;
    }
  }

  // ─── Pagination (server-side) ───────────────────────────────────────────

  onPageChange(event: { page: number; pageSize: number }): void {
    this.currentPage = event.page;
    this.pageSize = event.pageSize;
    this.loadBinRules();
  }

  // ─── Table Actions ────────────────────────────────────────────────────

  onTableAction(event: { option: any; row: any }): void {
    if (event.option.label === 'Edit') {
      this.openEditModal(event.row);
    } else if (event.option.label === 'Delete') {
      this.deleteBinRule(event.row);
    }
  }

  // ─── Add BIN Rule ─────────────────────────────────────────────────────

  openCreateModal(): void {
    this.clearForm();
    this.formMerchantId = this.selectedMerchantId || '';
    this.isCreateModalOpen = true;
    this.cdr.detectChanges();
  }

  closeCreateModal(): void {
    this.isCreateModalOpen = false;
    this.activeCreateTab = 'manual';
    this.clearForm();
    this.cdr.detectChanges();
  }

  onBulkUploadComplete(event: any): void {
    if (event.status === true) {
      this.showToast = true;
      this.toastMessage = event.message;
      this.toastType = 'success';
      this.activeCreateTab = 'manual';
      setTimeout(() => {
        this.showToast = false;
        this.closeCreateModal();
      }, 3000);
      this.loadBinRules();
    }
  }

  onCreateSubmit(): void {
    if (!this.formMerchantId) {
      this.modalError = 'Please select a merchant';
      return;
    }
    if (!this.validateBinRange()) return;

    this.isSaving = true;
    this.modalError = '';

    // Fetch latest monitoring data before saving (same as velocity add-rule)
    this.binConfigService.getMerchantMonitoring(this.formMerchantId).subscribe({
      next: (res: any) => {
        const monitoring = res?.data?.monitoring || {};
        const binRangeList = monitoring.restrictbinrange || [];

        if (res?.data?.use_new_bin_config === true) {
          // New BIN config: reject any BIN already configured for this merchant,
          // whether it sits in a range or exists as a single entry.
          const overlapError = this.findBinOverlapError(binRangeList, null);
          if (overlapError) {
            this.isSaving = false;
            this.modalError = overlapError;
            this.cdr.detectChanges();
            return;
          }
        } else {
          // Legacy flow: only an exact duplicate 'from' value is rejected.
          const exists = binRangeList.some((item: any) => String(item.from) === String(this.binFrom));
          if (exists) {
            this.isSaving = false;
            this.modalError = "A rule with this BIN 'From' value already exists.";
            this.cdr.detectChanges();
            return;
          }
        }

        // Build new range entry (same format as velocity)
        const rawStatus = this.binStatus?.id;
        const statusValue = rawStatus === 'inactive' ? 'inactive' : (rawStatus === true);

        const newRange = {
          from: this.binFrom,
          to: this.binTo,
          status: statusValue,
          cardType: this.binCardType?.id || null,
          scheme: this.binSchema?.id || null,
          type: this.binType?.id || null,
          description: this.binDescription
        };

        // Add to list
        binRangeList.push(newRange);
        monitoring.restrictbinrange = binRangeList;

        // Save via /base/create with updatedata (triggers dual-write)
        this.binConfigService.saveBinRule(this.formMerchantId, monitoring, newRange).subscribe({
          next: (saveRes: any) => {
            this.isSaving = false;
            if (saveRes.status === true) {
              this.showSuccessToast('BIN rule added successfully');
              this.closeCreateModal();
              this.loadBinRanges();
            } else {
              this.modalError = saveRes.message || 'Error adding BIN rule';
              this.cdr.detectChanges();
            }
          },
          error: (err: any) => {
            this.isSaving = false;
            this.modalError = err?.error?.message || 'Error adding BIN rule';
            this.cdr.detectChanges();
          }
        });
      },
      error: () => {
        this.isSaving = false;
        this.modalError = 'Error fetching merchant data';
        this.cdr.detectChanges();
      }
    });
  }

  // ─── Edit BIN Rule ────────────────────────────────────────────────────

  openEditModal(row: any): void {
    this.editData = row;
    this.originalFrom = String(row.fullData?.from ?? row.from ?? '');
    this.formMerchantId = row.merchant_id || this.selectedMerchantId || '';

    // Load form fields from row data (same as velocity edit-bin-rule)
    this.binFrom = String(row.from ?? '');
    this.binTo = String(row.to ?? '');
    this.binDescription = row.description || '';

    // Status: map display label back to storage value
    const raw = row.fullData?.status ?? row.status;
    if (raw === 'inactive' || raw === 'Inactive') {
      this.binStatus = { id: 'inactive', itemName: 'Inactive' };
    } else if (raw === true || raw === 'active' || raw === 'Allow') {
      this.binStatus = { id: true, itemName: 'Allow' };
    } else {
      this.binStatus = { id: false, itemName: 'Block' };
    }

    this.binCardType = { id: row.cardType || '', itemName: row.cardType || '' };
    this.binSchema = { id: row.scheme || '', itemName: row.scheme || '' };
    this.binType = { id: row.type || '', itemName: row.type || '' };

    this.binFromError = '';
    this.binToError = '';
    this.modalError = '';
    this.isEditModalOpen = true;
    this.cdr.detectChanges();
  }

  closeEditModal(): void {
    this.isEditModalOpen = false;
    this.editData = null;
    this.clearForm();
    this.cdr.detectChanges();
  }

  onEditSubmit(): void {
    if (!this.validateBinRange()) return;

    this.isSaving = true;
    this.modalError = '';

    // Fetch latest monitoring (same as velocity edit-bin-rule)
    this.binConfigService.getMerchantMonitoring(this.formMerchantId).subscribe({
      next: (res: any) => {
        const monitoring = res?.data?.monitoring || {};
        const binRangeList = monitoring.restrictbinrange || [];

        if (res?.data?.use_new_bin_config === true) {
          // The rule being edited is skipped, so it never conflicts with itself.
          const overlapError = this.findBinOverlapError(binRangeList, this.originalFrom);
          if (overlapError) {
            this.isSaving = false;
            this.modalError = overlapError;
            this.cdr.detectChanges();
            return;
          }
        }

        const rawStatus = this.binStatus?.id;
        const resolvedStatus = rawStatus === 'inactive' ? 'inactive' : (rawStatus === true);

        const updatedData = {
          from: this.binFrom,
          to: this.binTo,
          status: resolvedStatus,
          cardType: this.binCardType?.id || null,
          scheme: this.binSchema?.id || null,
          type: this.binType?.id || null,
          description: this.binDescription || ''
        };

        // Match by original 'from' value (same as velocity edit-bin-rule)
        const targetIndex = binRangeList.findIndex(
          (item: any) => String(item.from) === this.originalFrom
        );

        if (targetIndex >= 0) {
          binRangeList[targetIndex] = updatedData;
        } else {
          // Fallback: append if not found
          binRangeList.push(updatedData);
        }

        monitoring.restrictbinrange = binRangeList;

        // Save via /base/create with updatedata (triggers dual-write)
        this.binConfigService.saveBinRule(this.formMerchantId, monitoring, updatedData).subscribe({
          next: (saveRes: any) => {
            this.isSaving = false;
            if (saveRes.status === true) {
              this.showSuccessToast('BIN rule updated successfully');
              this.closeEditModal();
              this.loadBinRanges();
            } else {
              this.modalError = saveRes.message || 'Error updating BIN rule';
              this.cdr.detectChanges();
            }
          },
          error: (err: any) => {
            this.isSaving = false;
            this.modalError = err?.error?.message || 'Error updating BIN rule';
            this.cdr.detectChanges();
          }
        });
      },
      error: () => {
        this.isSaving = false;
        this.modalError = 'Error fetching merchant data';
        this.cdr.detectChanges();
      }
    });
  }

  // ─── Delete BIN Rule (same as velocity view-rules delete) ─────────────

  deleteBinRule(row: any): void {
    if (!confirm('Are you sure you want to delete this rule?')) return;

    const merchantId = row.merchant_id || this.selectedMerchantId;
    if (!merchantId) {
      this.showErrorToast('Cannot determine merchant for this rule');
      return;
    }

    this.isDeleting = true;
    this.cdr.detectChanges();

    // Fetch latest monitoring before delete
    this.binConfigService.getMerchantMonitoring(merchantId).subscribe({
      next: (res: any) => {
        const monitoring = res?.data?.monitoring || {};
        const binRangeList = monitoring.restrictbinrange || [];

        const digits = row.fullData?.from || row.from || '';
        const digitsTo = row.fullData?.to || row.to || '';

        // Remove the matching item from the array (match by from + to)
        const filteredList = binRangeList.filter((item: any) =>
          !(String(item.from) === String(digits) && String(item.to) === String(digitsTo))
        );

        monitoring.restrictbinrange = filteredList;

        // Delete via /base/create with deleteBinData (triggers dual-delete)
        this.binConfigService.deleteBinRule(
          merchantId,
          monitoring,
          { digits: String(digits), digitsTo: String(digitsTo) }
        ).subscribe({
          next: (delRes: any) => {
            this.isDeleting = false;
            if (delRes.status === true) {
              this.showSuccessToast('BIN rule deleted successfully');
              this.loadBinRanges();
            } else {
              this.showErrorToast(delRes.message || 'Error deleting BIN rule');
            }
            this.cdr.detectChanges();
          },
          error: (err: any) => {
            this.isDeleting = false;
            this.showErrorToast(err?.error?.message || 'Error deleting BIN rule');
            this.cdr.detectChanges();
          }
        });
      },
      error: () => {
        this.isDeleting = false;
        this.showErrorToast('Error fetching merchant data');
        this.cdr.detectChanges();
      }
    });
  }

  // ─── Validation (same as velocity add-rule/edit-bin-rule) ─────────────

  private validateBinField(value: string, fieldLabel: string): string {
    const val = String(value || '').trim();
    if (!val) return `${fieldLabel} is required`;
    if (!/^[0-9]+$/.test(val)) return `${fieldLabel} must contain only numbers`;
    if (val.length < 6 || val.length > 12) return 'BIN must be 6 to 12 digits';
    if (val.startsWith('0')) return `${fieldLabel} cannot start with 0`;
    return '';
  }

  /**
   * Check the BIN span being saved against every BIN already configured for the
   * merchant selected in the form. Returns the message for the first conflict,
   * or '' when the span is free.
   *
   * The list passed in belongs to a single merchant, so a BIN configured by a
   * different merchant is never a conflict.
   *
   * @param existingRanges The merchant's current restrictbinrange entries.
   * @param originalFrom   'from' of the rule being edited, or null when adding.
   */
  private findBinOverlapError(existingRanges: any[], originalFrom: string | null): string {
    const from = Number(this.binFrom);
    const to = Number(this.binTo);

    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return '';
    }

    for (const item of existingRanges || []) {
      // Skip the rule being edited — matched by its original 'from', exactly as
      // the save below does — so an in-place edit never conflicts with itself.
      if (originalFrom !== null && String(item.from) === originalFrom) {
        continue;
      }

      const itemFrom = Number(item.from);
      const itemTo = Number(item.to);
      if (!Number.isFinite(itemFrom) || !Number.isFinite(itemTo)) {
        continue;
      }

      // Inclusive overlap, across BIN lengths — any card matching both spans is a conflict.
      if (binSpansOverlap(from, to, itemFrom, itemTo)) {
        return itemFrom === itemTo
          ? this.BIN_OVERLAP_SINGLE_ERROR
          : this.BIN_OVERLAP_RANGE_ERROR;
      }
    }

    return '';
  }

  private validateBinRange(): boolean {
    this.binFromError = this.validateBinField(this.binFrom, 'From Card');
    this.binToError = this.validateBinField(this.binTo, 'To Card');

    if (this.binFromError || this.binToError) return false;

    if (Number(this.binFrom) > Number(this.binTo)) {
      this.binToError = 'To Card must be greater than or equal to From Card';
      return false;
    }

    return true;
  }

  onBinFromChange(val: any): void {
    this.binFrom = String(val ?? '');
    if (this.binFromError) {
      this.binFromError = this.validateBinField(this.binFrom, 'From Card');
    }
  }

  onBinToChange(val: any): void {
    this.binTo = String(val ?? '');
    if (this.binToError) {
      this.binToError = this.validateBinField(this.binTo, 'To Card');
    }
  }

  onBinFromBlur(): void {
    this.binFromError = this.validateBinField(this.binFrom, 'From Card');
  }

  onBinToBlur(): void {
    this.binToError = this.validateBinField(this.binTo, 'To Card');
  }

  get isSubmitDisabled(): boolean {
    return !this.binFrom?.trim() || !this.binTo?.trim() || !!this.binFromError || !!this.binToError;
  }

  // ─── Form Helpers ─────────────────────────────────────────────────────

  private clearForm(): void {
    this.binFrom = '';
    this.binTo = '';
    this.binFromError = '';
    this.binToError = '';
    this.binCardType = { id: '', itemName: '' };
    this.binSchema = { id: '', itemName: '' };
    this.binType = { id: '', itemName: '' };
    this.binStatus = { id: false, itemName: 'Block' };
    this.binDescription = '';
    this.modalError = '';
    this.editData = null;
    this.originalFrom = '';
    this.formMerchantId = '';
  }

  onFormMerchantChange(option: VmsSelectOption): void {
    this.formMerchantId = option?.id?.toString() || '';
  }

  // ─── Bulk Upload Modal ───────────────────────────────────────────────

  openBulkUploadModal(): void {
    this.isBulkUploadModalOpen = true;
    this.bulkMerchantId = this.selectedMerchantId || '';
    this.resetBulkUploadForm();
    this.cdr.detectChanges();
  }

  closeBulkUploadModal(): void {
    this.isBulkUploadModalOpen = false;
    this.resetBulkUploadForm();
    this.cdr.detectChanges();
  }

  private resetBulkUploadForm(): void {
    this.bulkMerchantId = '';
    this.bulkFileName = '';
    this.bulkFile = null;
    this.bulkUploadStatus = 'idle';
    this.bulkUploadProgress = 0;
    this.bulkUploadError = '';
    this.bulkUploadResult = null;
  }

  onBulkMerchantChange(option: VmsSelectOption): void {
    this.bulkMerchantId = option?.id?.toString() || '';
  }

  onBulkFileSelected(event: any): void {
    const file = event?.file || event;
    if (file) {
      // Validate file type - ONLY CSV allowed
      if (!file.name.toLowerCase().endsWith('.csv')) {
        this.bulkUploadError = 'Please select a valid CSV file (.csv only)';
        this.bulkFile = null;
        this.bulkFileName = '';
        this.cdr.detectChanges();
        return;
      }

      // Validate file size (5MB max = 5242880 bytes)
      const maxSizeBytes = 5242880;
      if (file.size > maxSizeBytes) {
        this.bulkUploadError = `File size exceeds 5MB limit. File size: ${(file.size / 1024 / 1024).toFixed(2)}MB`;
        this.bulkFile = null;
        this.bulkFileName = '';
        this.cdr.detectChanges();
        return;
      }

      this.bulkFile = file;
      this.bulkFileName = file.name;
      this.bulkUploadError = '';
    }
    this.cdr.detectChanges();
  }

  downloadCsvTemplate(): void {
    const csvContent = `From Card,To Card,Status,Card Type,Scheme,Type,Description
123456,123500,Allow,POINT,Visa,Credit,Sample BIN range`;

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', 'bin-template.csv');
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  }

  onBulkUploadSubmit(): void {
    if (!this.bulkMerchantId) {
      this.bulkUploadError = 'Please select a merchant';
      return;
    }
    if (!this.bulkFile) {
      this.bulkUploadError = 'Please select a CSV file';
      return;
    }

    this.bulkUploadStatus = 'uploading';
    this.bulkUploadError = '';
    this.bulkUploadProgress = 0;
    this.cdr.detectChanges();

    // Parse CSV file
    const reader = new FileReader();
    reader.onload = (e: any) => {
      try {
        const csv = e.target.result;
        const bins = this.parseCsv(csv);

        if (!bins || bins.length === 0) {
          this.bulkUploadError = 'No valid BIN records found in CSV file';
          this.bulkUploadStatus = 'error';
          this.cdr.detectChanges();
          return;
        }

        // Call API to bulk create
        this.binConfigService.bulkCreateBinRules(this.bulkMerchantId, bins).subscribe({
          next: (res: any) => {
            this.bulkUploadStatus = 'success';
            this.bulkUploadResult = res?.data || res;
            this.bulkUploadProgress = 100;
            this.showSuccessToast(`Bulk upload complete: ${this.bulkUploadResult.insertedCount} inserted`);
            this.cdr.detectChanges();
          },
          error: (err: any) => {
            this.bulkUploadStatus = 'error';
            this.bulkUploadError = err?.error?.message || 'Failed to upload BINs';
            this.bulkUploadResult = err?.error?.data;
            this.cdr.detectChanges();
          }
        });
      } catch (error: any) {
        this.bulkUploadStatus = 'error';
        this.bulkUploadError = 'Failed to parse CSV file: ' + error.message;
        this.cdr.detectChanges();
      }
    };

    reader.onerror = () => {
      this.bulkUploadStatus = 'error';
      this.bulkUploadError = 'Failed to read CSV file';
      this.cdr.detectChanges();
    };

    reader.readAsText(this.bulkFile);
  }

  private parseCsv(csv: string): any[] {
    const lines = csv.trim().split('\n');
    if (lines.length < 2) {
      return [];
    }

    const header = lines[0].split(',').map((h: string) => h.trim().toLowerCase());
    const bins: any[] = [];

    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;

      const values = line.split(',').map((v: string) => v.trim());
      const bin: any = {};

      header.forEach((h: string, idx: number) => {
        if (h === 'from card') bin.from = values[idx];
        if (h === 'to card') bin.to = values[idx];
        if (h === 'status') bin.status = values[idx];
        if (h === 'card type') bin.cardType = values[idx];
        if (h === 'scheme') bin.scheme = values[idx];
        if (h === 'type') bin.type = values[idx];
        if (h === 'description') bin.description = values[idx];
      });

      // Convert status to backend format (Allow → active, Block → blocked)
      if (bin.status) {
        bin.status = bin.status === 'Allow' ? true : (bin.status === 'Block' ? false : 'inactive');
      }

      bins.push(bin);
    }

    return bins;
  }

  onBulkUploadDone(): void {
    this.closeBulkUploadModal();
    this.loadBinRanges();
  }

  // ─── Toast Helpers ────────────────────────────────────────────────────

  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }
}
