/* eslint-disable @typescript-eslint/no-explicit-any */
import { Component, inject, Input, OnInit, ChangeDetectorRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../../../shared/services/api.service';
import { environment } from '../../../../../../environments/environment';
import { VmsCardComponent } from '../../../../../shared/components/layout-components/vms-card/vms-card.component';
import { AccordionComponent } from '../../../../../shared/components/layout-components/vms-accordion/accordion.component';
import { VmsModalComponent } from '../../../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsButtonComponent } from '../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsSwitchComponent } from '../../../../../shared/components/forms-components/vms-switch/vms-switch.component';
import { VmsSpinnerComponent } from '../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { VmsFieldGroupComponent } from '../../../../../shared/components/forms-components/vms-field-group/vms-field-group.component';

export interface Ga4Tag {
  uuid: string;
  name: string;
  tag: string;
  isActive: boolean;
  parameters: Ga4Parameter[];
}

export interface Ga4Parameter {
  uuid: string;
  name: string;
  parameter: string;
  event: string;
  isActive: boolean;
}

@Component({
  selector: 'app-analytics',
  imports: [
    CommonModule,
    FormsModule,
    VmsCardComponent,
    AccordionComponent,
    VmsModalComponent,
    VmsButtonComponent,
    VmsInputComponent,
    VmsSelectComponent,
    VmsSwitchComponent,
    VmsSpinnerComponent,
    VmsToastComponent,
    VmsFieldGroupComponent,
  ],
  templateUrl: './analytics.component.html',
  styleUrl: './analytics.component.scss',
})
export class AnalyticsComponent implements OnInit {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() merchantId = '';

  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  API_URL = environment.apiUrl;

  // Component state
  ga4Tags: Ga4Tag[] = [];
  isLoading = false;
  isSaving = false;
  errorMessage = '';

  // Track which accordions are expanded (by index) to preserve state across saves
  expandedAccordions: Set<number> = new Set();

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Add/Edit Tag Modal
  isAddTagModalVisible = false;
  isEditTagMode = false;
  editingTagIndex = -1;
  tagFormData = {
    name: '',
    tag: '',
  };
  tagFormErrors = {
    name: '',
    tag: '',
  };

  // Deleted for a short while — Delete Tag Modal
  // isDeleteTagModalVisible = false;
  // deleteTagIndex = -1;

  // Add/Edit/View Parameter Modal
  isParameterModalVisible = false;
  parameterModalMode: 'add' | 'edit' | 'view' = 'add';
  editingParamTagIndex = -1;
  editingParamIndex = -1;
  parameterFormData = {
    name: '',
    parameter: '',
    event: '',
    isActive: true,
  };
  parameterFormErrors = {
    name: '',
    parameter: '',
    event: '',
  };

  // Deleted for a short while — Delete Parameter Modal
  // isDeleteParameterModalVisible = false;
  // deleteParamTagIndex = -1;
  // deleteParamIndex = -1;

  // Available keys for the parameter JSON textarea
  readonly availableParameterKeys: string[] = [
    'payflow_txn_id',
    'merchant_order_token',
    'merchant_id',
    'merchant_name',
    'payment_page',
    'currency',
    'amount',
    'email',
    'phone',
    'customer_email',
    'customer_mobile',
    'customer_first_name',
    'customer_last_name',
    'billing_address',
    'billing_city',
    'country_code',
    'mid',
    'points_multiplier',
    'page_load_timestamp',
    'trans_id',
    'api_key',
    'pg_cancel_url',
    'card_number',
    'exp_date',
    'cardCode',
    'card_holder_name',
    'mask_email',
    'mask_mobile',
  ];

  // Events loaded from GA4 masters (per modal open)
  isMastersLoading = false;
  mastersLoadError = '';
  masterEvents: { id: string; itemName: string }[] = [];
  selectedEventOption: { id: string; itemName: string } | null = null;
  eventStaleWarning = '';

  ngOnInit(): void {
    if (this.merchantId) {
      this.loadGa4Tags();
    }
  }

  // ── Data Loading ───────────────────────────────────────────────────────────

  loadGa4Tags(): void {
    if (!this.merchantId) return;
    this.isLoading = true;
    this.errorMessage = '';

    this.apiService.get(`${this.API_URL}/merchant/ga4-tags/byid/${this.merchantId}`).subscribe({
      next: (res: any) => {
        this.ga4Tags = res?.data?.ga4Tags || [];
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        this.isLoading = false;
        this.errorMessage = err?.message || 'Failed to load GA4 tags. Please try again.';
        this.cdr.detectChanges();
      },
    });
  }

  // ── Save (called by parent edit-merchant onSave) ───────────────────────────

  save(): void {
    if (!this.merchantId) return;
    this.isSaving = true;

    const payload = { ga4Tags: this.ga4Tags };

    this.apiService.put(`${this.API_URL}/merchant/ga4-tags/byid/${this.merchantId}`, payload).subscribe({
      next: (res: any) => {
        this.isSaving = false;
        // Update local state from response without full reload to preserve accordion state
        if (res?.data?.ga4Tags) {
          this.ga4Tags = res.data.ga4Tags;
        }
        this.showToastMsg('GA4 tags saved successfully!', 'success');
        this.cdr.detectChanges();
      },
      error: (err: any) => {
        this.isSaving = false;
        const msg = err?.message || 'Failed to save GA4 tags.';
        if (msg.toLowerCase().includes('timeout')) {
          this.showToastMsg('Save operation timed out. Please try again.', 'error');
        } else {
          this.showToastMsg(msg, 'error');
        }
        this.cdr.detectChanges();
      },
    });
  }

  // ── Tag CRUD ─────────────────────────────────────────────────────────────────

  /** Track accordion expanded state to preserve across re-renders */
  onAccordionToggle(index: number, expanded: boolean): void {
    if (expanded) {
      this.expandedAccordions.add(index);
    } else {
      this.expandedAccordions.delete(index);
    }
    this.cdr.detectChanges();
  }

  isAccordionExpanded(index: number): boolean {
    return this.expandedAccordions.has(index);
  }

  openAddTagModal(): void {
    this.isEditTagMode = false;
    this.editingTagIndex = -1;
    this.tagFormData = { name: '', tag: '' };
    this.tagFormErrors = { name: '', tag: '' };
    this.isAddTagModalVisible = true;
    this.cdr.detectChanges();
  }

  closeAddTagModal(): void {
    this.isAddTagModalVisible = false;
    this.tagFormData = { name: '', tag: '' };
    this.tagFormErrors = { name: '', tag: '' };
    this.cdr.detectChanges();
  }

  validateTagForm(): boolean {
    this.tagFormErrors = { name: '', tag: '' };

    const sanitizedName = this.sanitizeInput(this.tagFormData.name).trim();
    const sanitizedTag = this.sanitizeInput(this.tagFormData.tag).trim();

    let isValid = true;

    // ── Basic field validation ─────────────────────────────────────────────
    if (!sanitizedName || sanitizedName.length === 0) {
      this.tagFormErrors.name = 'Tag name is required';
      isValid = false;
    } else if (sanitizedName.length > 50) {
      this.tagFormErrors.name = 'Tag name must not exceed 50 characters';
      isValid = false;
    }

    if (!sanitizedTag || sanitizedTag.length === 0) {
      this.tagFormErrors.tag = 'Google Tag ID is required';
      isValid = false;
    } else if (!/^G-[A-Za-z0-9]{1,28}$/.test(sanitizedTag)) {
      this.tagFormErrors.tag = 'Must start with G- followed by 1 to 28 alphanumeric characters (e.g. G-ABC123XYZ)';
      isValid = false;
    }

    // ── Duplicate validation (skip for the tag being edited) ──────────────
    this.ga4Tags.forEach((existingTag, index) => {
      // Skip the tag being edited
      if (this.isEditTagMode && index === this.editingTagIndex) return;

      if (sanitizedName && existingTag.name.trim().toLowerCase() === sanitizedName.toLowerCase()) {
        this.tagFormErrors.name = 'A tag with this name already exists';
        isValid = false;
      }

      if (sanitizedTag && existingTag.tag.trim().toLowerCase() === sanitizedTag.toLowerCase()) {
        this.tagFormErrors.tag = 'This Google Tag ID is already in use';
        isValid = false;
      }
    });

    return isValid;
  }

  saveTag(): void {
    if (!this.validateTagForm()) {
      // Keep modal open and show validation errors
      this.cdr.detectChanges();
      return;
    }

    const sanitizedName = this.sanitizeInput(this.tagFormData.name);
    const sanitizedTag = this.sanitizeInput(this.tagFormData.tag);

    if (this.isEditTagMode && this.editingTagIndex >= 0) {
      this.ga4Tags[this.editingTagIndex].name = sanitizedName;
      this.ga4Tags[this.editingTagIndex].tag = sanitizedTag;
    } else {
      const defaultParam: Ga4Parameter = {
        uuid: crypto.randomUUID(),
        name: 'Generic Page Load parameters',
        parameter: '{\n    merchant_id,\n    merchant_name,\n    merchant_order_token,\n    payflow_txn_id,\n    amount\n}',
        event: 'payment_page_view',
        isActive: true,
      };
      const newTag: Ga4Tag = {
        uuid: crypto.randomUUID(),
        name: sanitizedName,
        tag: sanitizedTag,
        isActive: true,
        parameters: [defaultParam],
      };
      this.ga4Tags.push(newTag);
      // Auto-expand the newly added tag's accordion
      this.expandedAccordions.add(this.ga4Tags.length - 1);
    }

    this.isAddTagModalVisible = false;
    this.tagFormData = { name: '', tag: '' };
    this.tagFormErrors = { name: '', tag: '' };
    this.save();
  }

  // Deleted for a short while — Tag Delete methods
  // openDeleteTagModal(index: number): void {
  //   this.deleteTagIndex = index;
  //   this.isDeleteTagModalVisible = true;
  //   this.cdr.detectChanges();
  // }

  // confirmDeleteTag(): void {
  //   if (this.deleteTagIndex < 0 || this.deleteTagIndex >= this.ga4Tags.length) return;

  //   const indexToDelete = this.deleteTagIndex;
  //   const deletedTag = this.ga4Tags[indexToDelete];

  //   // Close modal and clear state immediately for UX
  //   this.isDeleteTagModalVisible = false;
  //   this.deleteTagIndex = -1;
  //   this.cdr.detectChanges();

  //   // Build payload with the tag removed
  //   const updatedTags = this.ga4Tags.filter((_, i) => i !== indexToDelete);
  //   const payload = { ga4Tags: updatedTags };

  //   this.isSaving = true;
  //   this.cdr.detectChanges();

  //   this.apiService.put(`${this.API_URL}/merchant/ga4-tags/byid/${this.merchantId}`, payload).subscribe({
  //     next: (res: any) => {
  //       // Commit the deletion to local state only on success
  //       this.ga4Tags = res?.data?.ga4Tags ?? updatedTags;
  //       this.isSaving = false;
  //       this.showToastMsg(`Tag "${deletedTag.name}" deleted successfully.`, 'success');
  //       this.cdr.detectChanges();
  //     },
  //     error: (err: any) => {
  //       // Do NOT remove the tag from the UI — deletion failed
  //       this.isSaving = false;
  //       const msg = err?.message || 'Failed to delete tag. Please try again.';
  //       this.showToastMsg(msg, 'error');
  //       this.cdr.detectChanges();
  //     },
  //   });
  // }

  // cancelDeleteTag(): void {
  //   this.isDeleteTagModalVisible = false;
  //   this.deleteTagIndex = -1;
  //   this.cdr.detectChanges();
  // }

  // ── Tag Toggle ─────────────────────────────────────────────────────────────

  toggleTagActive(index: number): void {
    if (index < 0 || index >= this.ga4Tags.length) return;

    const previousState = this.ga4Tags[index].isActive;
    this.ga4Tags[index].isActive = !previousState;
    this.cdr.detectChanges();

    const payload = { ga4Tags: this.ga4Tags };

    this.apiService.put(`${this.API_URL}/merchant/ga4-tags/byid/${this.merchantId}`, payload).subscribe({
      next: () => {
        this.showToastMsg('Tag status updated successfully!', 'success');
        this.cdr.detectChanges();
      },
      error: () => {
        // Rollback on failure
        this.ga4Tags[index].isActive = previousState;
        this.showToastMsg('Failed to update tag status. Change has been reverted.', 'error');
        this.cdr.detectChanges();
      },
    });
  }

  // ── Sanitization ───────────────────────────────────────────────────────────

  private sanitizeInput(value: string): string {
    if (!value) return '';
    return value.replace(/<[^>]*>/g, '');
  }

  // ── Toast helpers ──────────────────────────────────────────────────────────

  private showToastMsg(message: string, type: 'success' | 'error' | 'warning' | 'info'): void {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
  }

  // ── TrackBy for ngFor (prevents accordion re-rendering on data update) ─────

  trackByUuid(index: number, item: Ga4Tag): string {
    return item.uuid;
  }

  /**
   * Extracts keys from a parameter JSON string and returns them pipe-separated for table display.
   * Handles formats like: {key1, key2, key3} or key1, key2, key3
   */
  getParameterKeysDisplay(param: Ga4Parameter): string {
    const raw = param.parameter || '';
    const cleaned = raw.replace(/[{}]/g, '').trim();
    return cleaned.split(',').map(k => k.trim()).filter(k => k.length > 0).join(' | ');
  }

  // ── Parameter CRUD ─────────────────────────────────────────────────────────

  /**
   * Loads events from the GA4 masters API.
   * Pre-populates event selection state for edit mode.
   * Returns a Promise<boolean> — true on success, false on failure.
   */
  loadEventsForModal(mode: 'add' | 'edit', existingParam?: any): Promise<boolean> {
    this.isMastersLoading = true;
    this.mastersLoadError = '';

    return new Promise<boolean>((resolve) => {
      this.apiService.get(`${this.API_URL}/ga4-masters?type=event&isActive=true`).subscribe({
        next: (eventRes: any) => {
          // Map API items to { id, itemName } for vms-select
          this.masterEvents = (eventRes?.data?.items ?? []).map((master: any) => ({
            id: master._id,
            itemName: master.name,
            _value: master.value,
          }));

          if (mode === 'edit' && existingParam) {
            // Pre-select event dropdown by matching master.value === existingParam.event
            const eventItems: any[] = (eventRes?.data?.items ?? []);
            const matchedEvent = eventItems.find((m: any) => m.value === existingParam.event);
            if (matchedEvent) {
              this.selectedEventOption = { id: matchedEvent._id, itemName: matchedEvent.name };
              this.eventStaleWarning = '';
            } else {
              this.selectedEventOption = null;
              this.eventStaleWarning = existingParam.event
                ? `Previously configured event "${existingParam.event}" is no longer in the master list.`
                : '';
            }
          } else {
            // Add mode — clear selections and warnings
            this.selectedEventOption = null;
            this.eventStaleWarning = '';
          }

          this.isMastersLoading = false;
          this.cdr.detectChanges();
          resolve(true);
        },
        error: (_err: any) => {
          this.mastersLoadError = 'Failed to load master data';
          this.showToastMsg('Failed to load master data. Please try again.', 'error');
          this.isMastersLoading = false;
          this.cdr.detectChanges();
          resolve(false);
        },
      });
    });
  }

  /**
   * Opens the Add Parameter modal for the given tag index.
   * Shows the modal immediately; events are loaded in the background.
   */
  openAddParameterModal(tagIndex: number): void {
    this.parameterModalMode = 'add';
    this.editingParamTagIndex = tagIndex;
    this.editingParamIndex = -1;
    this.parameterFormData = {
      name: '',
      parameter: '',
      event: '',
      isActive: true,
    };
    this.parameterFormErrors = { name: '', parameter: '', event: '' };
    this.isParameterModalVisible = true;
    this.cdr.detectChanges();

    // Load events in background — form is usable immediately
    this.loadEventsForModal('add');
  }

  /**
   * Opens the Edit Parameter modal pre-populated with existing values.
   * Shows the modal immediately; events are loaded in the background.
   */
  openEditParameterModal(tagIndex: number, paramIndex: number): void {
    const tag = this.ga4Tags[tagIndex];
    if (!tag || !tag.parameters[paramIndex]) return;

    const param = tag.parameters[paramIndex];
    this.parameterModalMode = 'edit';
    this.editingParamTagIndex = tagIndex;
    this.editingParamIndex = paramIndex;
    this.parameterFormData = {
      name: param.name,
      parameter: param.parameter,
      event: param.event,
      isActive: param.isActive,
    };
    this.parameterFormErrors = { name: '', parameter: '', event: '' };
    this.isParameterModalVisible = true;
    this.cdr.detectChanges();

    // Load events in background — form is usable immediately
    this.loadEventsForModal('edit', param);
  }

  /** Handle event selection change from vms-select */
  onEventSelected(option: any): void {
    if (option && typeof option === 'object' && option.id !== undefined) {
      this.selectedEventOption = { id: option.id, itemName: option.itemName };
      // Find the backing master record to get the event value
      const eventItems = (this.masterEvents as any[]);
      const found = eventItems.find((m: any) => m.id === option.id);
      if (found) {
        this.parameterFormData.event = found._value ?? option.id;
      }
      this.eventStaleWarning = '';
    }
  }

  /**
   * Opens the View Parameter modal displaying read-only fields.
   */
  openViewParameterModal(tagIndex: number, paramIndex: number): void {
    const tag = this.ga4Tags[tagIndex];
    if (!tag || !tag.parameters[paramIndex]) return;

    const param = tag.parameters[paramIndex];
    this.parameterModalMode = 'view';
    this.editingParamTagIndex = tagIndex;
    this.editingParamIndex = paramIndex;
    this.parameterFormData = {
      name: param.name,
      parameter: param.parameter,
      event: param.event,
      isActive: param.isActive,
    };
    this.parameterFormErrors = { name: '', parameter: '', event: '' };
    this.isParameterModalVisible = true;
    this.cdr.detectChanges();
  }

  /**
   * Closes the parameter modal without saving.
   */
  closeParameterModal(): void {
    this.isParameterModalVisible = false;
    this.editingParamTagIndex = -1;
    this.editingParamIndex = -1;
    this.parameterFormData = { name: '', parameter: '', event: '', isActive: true };
    this.parameterFormErrors = { name: '', parameter: '', event: '' };
    this.cdr.detectChanges();
  }

  /**
   * Validates parameter form data.
   * Name, parameter JSON block, and event must all be provided.
   * Parameter must be in format: { key1, key2, key3 }
   */
  private validateParameterForm(): boolean {
    let isValid = true;
    this.parameterFormErrors = { name: '', parameter: '', event: '' };

    if (!this.parameterFormData.name?.trim()) {
      this.parameterFormErrors.name = 'Name is required.';
      isValid = false;
    }

    const paramRaw = this.parameterFormData.parameter?.trim() ?? '';
    if (!paramRaw) {
      this.parameterFormErrors.parameter = 'Parameter JSON is required.';
      isValid = false;
    } else if (!paramRaw.startsWith('{') || !paramRaw.endsWith('}')) {
      this.parameterFormErrors.parameter = 'Must be wrapped in { } braces, e.g. { key1, key2 }';
      isValid = false;
    } else {
      // Extract content between braces
      const inner = paramRaw.slice(1, -1).trim();
      if (!inner) {
        this.parameterFormErrors.parameter = 'At least one key is required inside { }';
        isValid = false;
      } else {
        // Split by comma, validate each key
        const keys = inner.split(',').map(k => k.trim()).filter(k => k.length > 0);
        if (keys.length === 0) {
          this.parameterFormErrors.parameter = 'No valid keys found. Separate keys with commas.';
          isValid = false;
        } else {
          for (const key of keys) {
            if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
              this.parameterFormErrors.parameter = `Invalid key "${key}". Use only letters, numbers, and underscores.`;
              isValid = false;
              break;
            }
          }
        }

        // Check total length after key validation passes
        if (isValid && paramRaw.length > 500) {
          this.parameterFormErrors.parameter = 'Parameter block is too long. Please reduce the number of keys.';
          isValid = false;
        }
      }
    }

    if (!this.parameterFormData.event) {
      this.parameterFormErrors.event = 'Event selection is required.';
      isValid = false;
    }

    return isValid;
  }

  /**
   * Saves the parameter (add or edit mode).
   * Validates, sanitizes, then persists via save().
   */
  saveParameter(): void {
    if (!this.validateParameterForm()) {
      this.cdr.detectChanges();
      return;
    }

    const tag = this.ga4Tags[this.editingParamTagIndex];
    if (!tag) return;

    const paramName = this.sanitizeInput(this.parameterFormData.name).trim();
    const paramJson = this.parameterFormData.parameter.trim();
    const paramEvent = this.parameterFormData.event;

    if (this.parameterModalMode === 'add') {
      const newParameter: Ga4Parameter = {
        uuid: crypto.randomUUID(),
        name: paramName,
        parameter: paramJson,
        event: paramEvent,
        isActive: this.parameterFormData.isActive,
      };
      tag.parameters.push(newParameter);
    } else if (this.parameterModalMode === 'edit') {
      const existingParam = tag.parameters[this.editingParamIndex];
      if (!existingParam) return;
      existingParam.name = paramName;
      existingParam.parameter = paramJson;
      existingParam.event = paramEvent;
      existingParam.isActive = this.parameterFormData.isActive;
    }

    this.isParameterModalVisible = false;
    this.save();
    this.cdr.detectChanges();
  }

  // Deleted for a short while — Delete Parameter methods
  // openDeleteParameterModal(tagIndex: number, paramIndex: number): void {
  //   this.deleteParamTagIndex = tagIndex;
  //   this.deleteParamIndex = paramIndex;
  //   this.isDeleteParameterModalVisible = true;
  //   this.cdr.detectChanges();
  // }

  // /**
  //  * Confirms and executes parameter deletion.
  //  */
  // confirmDeleteParameter(): void {
  //   const tag = this.ga4Tags[this.deleteParamTagIndex];
  //   if (!tag || this.deleteParamIndex < 0 || this.deleteParamIndex >= tag.parameters.length) {
  //     this.cancelDeleteParameter();
  //     return;
  //   }

  //   tag.parameters.splice(this.deleteParamIndex, 1);
  //   this.isDeleteParameterModalVisible = false;
  //   this.deleteParamTagIndex = -1;
  //   this.deleteParamIndex = -1;
  //   this.save();
  //   this.cdr.detectChanges();
  // }

  // /**
  //  * Cancels parameter deletion and closes the modal.
  //  */
  // cancelDeleteParameter(): void {
  //   this.isDeleteParameterModalVisible = false;
  //   this.deleteParamTagIndex = -1;
  //   this.deleteParamIndex = -1;
  //   this.cdr.detectChanges();
  // }

}
