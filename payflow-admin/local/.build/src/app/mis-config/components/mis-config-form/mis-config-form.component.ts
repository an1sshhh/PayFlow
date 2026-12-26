import { Component, OnInit, OnDestroy, inject, ChangeDetectorRef, NgZone, PLATFORM_ID } from '@angular/core';
import { CommonModule, isPlatformBrowser } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { FormBuilder, FormGroup, FormArray, AbstractControl, Validators, ReactiveFormsModule } from '@angular/forms';
import { MisConfigService } from '../../mis-config.service';
import { MisConfig, ReferenceData, ColumnDefinition, MerchantOption, MerchantRef } from '../../mis-config.model';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSpinnerComponent } from '../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';

@Component({
  selector: 'app-mis-config-form',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsSpinnerComponent,
    VmsToastComponent
  ],
  templateUrl: './mis-config-form.component.html',
  styleUrls: ['./mis-config-form.component.scss']
})
export class MisConfigFormComponent implements OnInit, OnDestroy {
  /**
   * Marker class put on <body> while this screen is open.
   *
   * The mapping-field dropdown renders inside a CDK overlay attached to <body>,
   * outside this component's DOM, so a scoped ::ng-deep rule in our stylesheet
   * cannot reach it. The rule therefore has to be unscoped — gating it on this
   * class keeps it off every other screen's dropdowns, and lets us leave the
   * shared vms-select component untouched.
   */
  private static readonly BODY_SCOPE_CLASS = 'mis-config-form-open';

  /**
   * Watches the CDK overlay container so dropdown options get the same native
   * tooltip the trigger has. The options are rendered by vms-select inside an
   * overlay we don't own and can't add a [title] binding to, so the attribute
   * is set on the nodes after they appear. Only childList is observed — setting
   * `title` is an attribute mutation, so this cannot re-trigger itself.
   */
  private optionTooltipObserver: MutationObserver | null = null;

  private readonly platformId = inject(PLATFORM_ID);
  private readonly zone = inject(NgZone);
  private readonly fb = inject(FormBuilder);
  private readonly misConfigService = inject(MisConfigService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);

  mode: 'add' | 'edit' | 'copy' = 'add';
  configId: string | null = null;
  isLoading = false;
  isSaving = false;

  referenceData: ReferenceData | null = null;

  // Merchant dropdown (same pattern as reports-server funnel view)
  merchantList: MerchantOption[] = [];
  merchantOptions: VmsSelectOption[] = [{ id: '', itemName: 'All Merchants' }];
  selectedMerchants: VmsSelectOption[] = [];
  readonly ALL_MERCHANTS_ID = '';

  form!: FormGroup;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  fileTypeOptions: VmsSelectOption[] = [];
  typeOptions: VmsSelectOption[] = [];
  alignmentOptions: VmsSelectOption[] = [];
  statusOptions = [
    { id: true, itemName: 'Active' },
    { id: false, itemName: 'Inactive' }
  ];

  ngOnInit(): void {
    if (isPlatformBrowser(this.platformId)) {
      document.body.classList.add(MisConfigFormComponent.BODY_SCOPE_CLASS);
      this.startOptionTooltips();
    }

    const snapshot = this.route.snapshot;
    if (snapshot.url.some(seg => seg.path === 'add')) {
      this.mode = 'add';
    } else if (snapshot.url.some(seg => seg.path === 'copy')) {
      this.mode = 'copy';
      this.configId = snapshot.params['id'] || null;
    } else {
      this.mode = 'edit';
      this.configId = snapshot.params['id'] || null;
    }

    this.initializeForm();
    this.loadReferenceData();
    this.loadMerchants();
  }

  ngOnDestroy(): void {
    if (isPlatformBrowser(this.platformId)) {
      document.body.classList.remove(MisConfigFormComponent.BODY_SCOPE_CLASS);
    }
    this.optionTooltipObserver?.disconnect();
    this.optionTooltipObserver = null;
  }

  /**
   * Start tagging dropdown options with a native tooltip while this screen is
   * open. Options are re-rendered as the user types in the select's search box,
   * so a one-off pass isn't enough — the observer catches each new batch.
   */
  private startOptionTooltips(): void {
    if (typeof MutationObserver === 'undefined') return;

    // MUST stay outside the Angular zone. zone.js patches MutationObserver, so
    // a callback created inside the zone schedules change detection on every
    // DOM mutation — and change detection mutates the DOM, which fires the
    // callback again. That feedback loop makes the CDK overlays misbehave (the
    // panel detaches while the trigger keeps its open state). Writing a title
    // attribute needs no change detection, so nothing here has to be zoned.
    this.zone.runOutsideAngular(() => {
      this.addOptionTooltips();
      this.optionTooltipObserver = new MutationObserver(() => this.addOptionTooltips());
      // The overlay container is created lazily by the CDK and may not exist
      // yet, so watch the body and narrow to the container in the callback.
      this.optionTooltipObserver!.observe(document.body, { childList: true, subtree: true });
    });
  }

  /** Set title="<full value>" on any option label that doesn't have one yet. */
  private addOptionTooltips(): void {
    const container = document.querySelector('.cdk-overlay-container');
    if (!container) return;
    container
      .querySelectorAll<HTMLElement>('.vms-select-option .vms-option-label:not([title])')
      .forEach((label) => {
        const text = (label.textContent || '').trim();
        if (text) label.title = text;
      });
  }

  /**
   * Full mapping field value for the native tooltip on the select, which is
   * truncated with an ellipsis once the name outgrows the column. The control
   * holds either a plain string or a vms-select {id, itemName} option.
   */
  getMappingFieldTitle(row: AbstractControl): string {
    const value = row.get('mappingFieldName')?.value;
    if (value && typeof value === 'object') {
      const opt = value as Record<string, unknown>;
      return String(opt['id'] ?? opt['itemName'] ?? '');
    }
    return value ? String(value) : '';
  }

  private initializeForm(): void {
    this.form = this.fb.group({
      title: ['', Validators.required],
      fileType: ['', Validators.required],
      fieldSeparation: [''],
      status: [true],
      fileNamePattern: [''],
      columns: this.fb.array([], this.minOneColumn)
    });
  }

  private minOneColumn = (control: unknown) => {
    const arr = control as FormArray;
    if (arr && arr.controls && arr.controls.length === 0) {
      return { atLeastOne: true };
    }
    return null;
  };

  get columns(): FormArray {
    return this.form.get('columns') as FormArray;
  }

  loadReferenceData(): void {
    this.isLoading = true;
    this.misConfigService.getReferenceData().subscribe({
      next: (response) => {
        this.isLoading = false;
        if (response.status && response.data) {
          this.referenceData = response.data;
          this.fileTypeOptions = (response.data.fileTypeOptions || []).map(ft => ({ id: ft, itemName: ft }));
          this.typeOptions = (response.data.typeOptions || []).map(t => ({ id: t, itemName: t }));
          this.alignmentOptions = (response.data.alignmentOptions || []).map(a => ({ id: a, itemName: a }));

          // File Type is currently frozen server-side to a single option (CSV).
          // Preselect it so the field reads as fixed rather than asking the user
          // to pick from a one-item list. Set as a full {id, itemName} option
          // because vms-select resolves a bare id against [options], which may
          // not have propagated to the child yet at this point.
          // Reverts to a normal user choice on its own once the server returns
          // more than one file type again.
          if (this.mode === 'add' && this.fileTypeOptions.length === 1) {
            this.form.get('fileType')?.setValue({ ...this.fileTypeOptions[0] });
          }

          if (this.mode === 'add') {
            this.addColumn();
          } else if (this.configId) {
            this.loadConfig(this.configId);
          }
        } else {
          this.isLoading = false;
          this.showToast_internal(response.message || 'Failed to load reference data', 'error');
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.isLoading = false;
        console.error('Error loading reference data:', error);
        this.showToast_internal('Failed to load reference data', 'error');
        this.cdr.markForCheck();
      }
    });
  }

  private loadConfig(id: string): void {
    this.misConfigService.getById(id).subscribe({
      next: (response) => {
        this.isLoading = false;
        if (response.status && response.data) {
          this.populateForm(response.data);
        } else {
          this.showToast_internal(response.message || 'Failed to load MIS Configuration', 'error');
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.isLoading = false;
        console.error('Error loading MIS Config:', error);
        this.showToast_internal('Failed to load MIS Configuration', 'error');
        this.cdr.markForCheck();
      }
    });
  }

  /**
   * Load active merchants for the Merchant dropdown.
   * Same source as the reports-server funnel view: POST /base/list { model: 'merchant' }.
   */
  private loadMerchants(): void {
    this.misConfigService.getMerchants().subscribe({
      next: (response) => {
        if (response.status && response.data) {
          this.merchantList = response.data?.items || [];
          this.merchantOptions = [
            { id: this.ALL_MERCHANTS_ID, itemName: 'All Merchants' },
            ...this.merchantList.map(m => ({
              id: m._id,
              itemName: m.name || m.mid || m._id
            }))
          ];
          // If config data arrived first, restore the saved merchant selection now
          if (this.pendingMerchants !== null) {
            this.restoreMerchantSelection(this.pendingMerchants);
            this.pendingMerchants = null;
          }
        } else {
          this.showToast_internal(response.message || 'Failed to load merchants', 'error');
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        console.error('Error loading merchants:', error);
        this.showToast_internal('Failed to load merchants', 'error');
        this.cdr.markForCheck();
      }
    });
  }

  /** Saved merchants kept temporarily until the merchant list is loaded */
  private pendingMerchants: MerchantRef[] | null = null;

  /**
   * Map saved MerchantRef[] back into select options.
   * A saved list covering every merchant → full "All Merchants" selection.
   */
  private restoreMerchantSelection(merchants: MerchantRef[] | null | undefined): void {
    if (!merchants || merchants.length === 0) {
      this.selectedMerchants = [];
      return;
    }
    if (this.merchantList.length > 0 && merchants.length >= this.merchantList.length) {
      // Everything was persisted → restore as full selection (All + every merchant)
      this.selectedMerchants = this.merchantOptions.map(o => ({ ...o }));
      return;
    }
    this.selectedMerchants = merchants.map(m => ({
      id: m.merchantId,
      itemName: this.merchantOptions.find(o => String(o.id) === String(m.merchantId))?.itemName
        || m.name || m.mid || m.merchantId
    }));
  }

  /**
   * Handle merchant multi-select change — "All Merchants" acts as a master checkbox:
   * - Checking it   → checks every merchant checkbox
   * - Unchecking it → clears the selection
   * - Unchecking any merchant while All is on → drops All, keeps the rest
   * - Checking the last remaining merchant manually → All re-checks automatically
   */
  onMerchantSelectionChange(selected: unknown): void {
    const incoming: VmsSelectOption[] = (Array.isArray(selected) ? selected : [])
      .map(opt => (opt && typeof opt === 'object' ? opt : { id: opt, itemName: String(opt ?? '') }))
      .filter(opt => opt.id !== undefined && opt.id !== null);

    const ids = new Set(incoming.map(opt => String(opt.id)));
    const hadAll = this.isAllMerchantsSelected();
    const allToggled = ids.has(this.ALL_MERCHANTS_ID) !== hadAll;

    if (allToggled) {
      this.selectedMerchants = hadAll
        ? [] // master checkbox unchecked → clear everything
        : this.merchantOptions.map(o => ({ ...o })); // master checked → check every merchant
      this.cdr.markForCheck();
      return;
    }

    // A specific merchant toggled — drop the master flag, re-add it when complete
    const withoutAll = incoming.filter(opt => String(opt.id) !== this.ALL_MERCHANTS_ID);
    const merchantsOnly = this.merchantOptions.filter(o => String(o.id) !== this.ALL_MERCHANTS_ID);
    const isComplete = merchantsOnly.length > 0 && withoutAll.length === merchantsOnly.length;

    this.selectedMerchants = isComplete
      ? this.merchantOptions.map(o => ({ ...o }))
      : withoutAll;
    this.cdr.markForCheck();
  }

  isAllMerchantsSelected(): boolean {
    return !!this.selectedMerchants?.some(opt => String(opt.id) === this.ALL_MERCHANTS_ID);
  }

  private populateForm(data: MisConfig): void {
    this.form.patchValue({
      title: data.title || '',
      fileType: data.fileType || '',
      fieldSeparation: data.fieldSeparation || '',
      status: data.status !== false,
      fileNamePattern: data.fileNamePattern || ''
    });

    this.setColumns(data.columns || []);

    if (this.columns.length === 0) {
      this.addColumn();
    }

    // Restore merchant selection once the merchant list is available
    if (this.merchantOptions.length > 1) {
      this.restoreMerchantSelection(data.merchants);
    } else {
      this.pendingMerchants = data.merchants || [];
    }
  }

  private setColumns(columns: ColumnDefinition[]): void {
    this.columns.clear();
    columns.forEach(col => {
      this.columns.push(this.createColumnGroup(col));
    });
  }

  private createColumnGroup(col?: ColumnDefinition): FormGroup {
    return this.fb.group({
      mappingFieldName: [col?.mappingFieldName || ''],
      fieldName: [col?.fieldName || '', Validators.required],
      // type is auto-populated from fieldTypeMapping — user cannot edit directly
      type: [{ value: col?.type || '', disabled: true }],
      fixedValue: [col?.fixedValue || ''],
      alignment: [col?.alignment || ''],
      padding: [col?.padding ?? null],
      startValue: [col?.startValue || ''],
      endValue: [col?.endValue || '']
    });
  }

  addColumn(): void {
    this.columns.push(this.createColumnGroup());
    this.cdr.detectChanges();
  }

  /** Insert a new blank column row right after the given index */
  addColumnAt(index: number): void {
    this.columns.insert(index + 1, this.createColumnGroup());
    this.cdr.detectChanges();
  }

  removeColumn(index: number): void {
    if (this.columns.length > 1) {
      this.columns.removeAt(index);
      this.cdr.detectChanges();
    }
  }

  getMappingOptions(): VmsSelectOption[] {
    if (!this.referenceData) return [];
    const source = this.referenceData.columnFieldNames;
    return (source || []).map(f => ({ id: f, itemName: f }));
  }

  /**
   * Get the field type for a given mapping field name
   * Returns the type from fieldTypeMapping extracted from schemas
   */
  getFieldTypeForMapping(mappingFieldName: string): string {
    if (!mappingFieldName) {
      console.warn('getFieldTypeForMapping: mappingFieldName is empty');
      return '';
    }

    if (!this.referenceData) {
      console.warn('getFieldTypeForMapping: referenceData is not loaded');
      return '';
    }

    if (!this.referenceData.fieldTypeMapping) {
      console.warn('getFieldTypeForMapping: fieldTypeMapping not available in referenceData', {
        referenceDataKeys: Object.keys(this.referenceData || {}),
        fieldTypeMappingExists: !!this.referenceData?.fieldTypeMapping
      });
      return '';
    }

    const fieldInfo = this.referenceData.fieldTypeMapping[mappingFieldName];
    if (!fieldInfo) {
      console.warn(`getFieldTypeForMapping: Field "${mappingFieldName}" not found in fieldTypeMapping`, {
        availableFields: Object.keys(this.referenceData.fieldTypeMapping).slice(0, 10)
      });
      return '';
    }

    // Map MongoDB types to UI type options
    const mappedType = this.mapMongoTypeToUIType(fieldInfo.type);
    console.log(`getFieldTypeForMapping: "${mappingFieldName}" (${fieldInfo.type}) → "${mappedType}"`);
    return mappedType;
  }

  /**
   * Map MongoDB field types to UI type options.
   *
   * Every value produced here MUST be one of the column `type` enum values the
   * server accepts (String | Number | AlphaNumeric | Date | Time). Boolean,
   * Object and array-of-object fields have no flat-file equivalent, so they map
   * to 'String' — the report generator renders 'String' and structured values
   * through the same branch (objects are JSON-stringified), so output is
   * unaffected. Emitting 'Boolean'/'Object' here writes a document the schema
   * rejects, which then fails on save/copy.
   */
  private mapMongoTypeToUIType(mongoType: string): string {
    if (!mongoType) return '';

    const typeMap: Record<string, string> = {
      'String': 'String',
      'Number': 'Number',
      'Date': 'Date',
      'Boolean': 'String',
      'ObjectId': 'String',
      'Object': 'String',
      'Array': 'String',
      'Array<String>': 'String',
      'Array<Number>': 'Number',
      'Array<Object>': 'String',
      'Array<Date>': 'Date',
      'Decimal': 'Number',
      'Buffer': 'String'
    };

    return typeMap[mongoType] || 'String';
  }

  /**
   * Handle mapping field change - auto-populate type
   * 
   * When a user selects a field from the "Mapping Field" dropdown:
   * 1. Extract the field name from the VmsSelect option
   * 2. Lookup the field's type from fieldTypeMapping (extracted from MongoDB schemas)
   * 3. Auto-populate the Type field with the mapped UI type
   * 4. The Type field remains disabled (read-only) so users cannot modify it
   * 
   * @param index - Index of the column row
   * @param selectedValue - The selected option from the VmsSelect dropdown
   */
  onMappingFieldChange(index: number, selectedValue: unknown): void {
    const column = this.columns.at(index) as FormGroup;
    if (!column) {
      console.warn('onMappingFieldChange: Column not found at index', index);
      return;
    }

    console.log('onMappingFieldChange triggered:', { index, selectedValue });

    // Extract the actual value from VmsSelect option
    // VmsSelect returns the full option object, we need the 'id' property
    let mappingFieldName: unknown = selectedValue;
    
    if (selectedValue && typeof selectedValue === 'object') {
      const optionObj = selectedValue as Record<string, unknown>;
      // Try to get 'id' property, fall back to 'itemName' if id doesn't exist
      mappingFieldName = optionObj['id'] !== undefined ? optionObj['id'] : optionObj['itemName'];
      console.log('Extracted field name from option:', { id: optionObj['id'], itemName: optionObj['itemName'], result: mappingFieldName });
    }

    console.log('Setting form values:', { index, mappingFieldName });
    
    // Set the mapping field name in the form
    column.get('mappingFieldName')?.setValue(mappingFieldName, { emitEvent: false });

    // Auto-populate the type field based on field type mapping
    const fieldType = this.getFieldTypeForMapping(String(mappingFieldName));
    console.log('Type lookup result:', { mappingFieldName, fieldType });
    
    if (fieldType) {
      // IMPORTANT: We must temporarily enable the disabled control to allow setting the value
      // In Angular Reactive Forms, setValue() does not work on disabled fields, so we:
      // 1. Enable the control temporarily
      // 2. Set the value
      // 3. Disable it again to maintain the read-only UI state
      const typeControl = column.get('type');
      if (typeControl) {
        const wasDisabled = typeControl.disabled;
        if (wasDisabled) {
          typeControl.enable({ emitEvent: false });
        }
        typeControl.setValue(fieldType, { emitEvent: false });
        if (wasDisabled) {
          typeControl.disable({ emitEvent: false });
        }
        console.log('Type field set successfully:', fieldType);
      }
    } else {
      console.warn('No type found, Type field not updated');
    }

    this.cdr.markForCheck();
  }

  getFieldLabel(field: string): string {
    const labels: Record<string, string> = {
      mappingFieldName: 'Mapping Field',
      fieldName: 'Field Name',
      type: 'Type',
      fixedValue: 'Fixed Value',
      alignment: 'Alignment',
      padding: 'Padding',
      startValue: 'PREFIX',
      endValue: 'SUFFIX'
    };
    return labels[field] || field;
  }

  get titleControl() {
    return this.form.get('title');
  }

  get fileTypeControl() {
    return this.form.get('fileType');
  }

  cancel(): void {
    this.router.navigate(['/mis-config']);
  }

  onSubmit(): void {
    if (this.form.invalid) {
      this.markFormTouched(this.form);
      this.showToast_internal('Please fill all required fields', 'warning');
      return;
    }

    if ((this.selectedMerchants || []).length === 0) {
      this.showToast_internal('Please select at least one merchant', 'warning');
      return;
    }

    this.isSaving = true;
    const payload = this.buildPayload();

    const request = this.mode === 'edit' && this.configId
      ? this.misConfigService.update(this.configId, payload)
      : this.misConfigService.create(payload);

    request.subscribe({
      next: (response) => {
        this.isSaving = false;
        if (response.status) {
          const msg = this.mode === 'edit'
            ? 'MIS Configuration updated successfully'
            : this.mode === 'copy'
              ? 'MIS Configuration copied successfully'
              : 'MIS Configuration created successfully';
          this.showToast_internal(msg, 'success');
          setTimeout(() => {
            this.router.navigate(['/mis-config']);
          }, 800);
        } else {
          this.showToast_internal(response.message || 'Failed to save MIS Configuration', 'error');
        }
        this.cdr.markForCheck();
      },
      error: (error) => {
        this.isSaving = false;
        console.error('Error saving MIS Config:', error);
        this.showToast_internal('Failed to save MIS Configuration', 'error');
        this.cdr.markForCheck();
      }
    });
  }

  private buildPayload(): MisConfig {
    // Use getRawValue() to include disabled controls (e.g. the 'type' field)
    const value = this.form.getRawValue();

    const unwrap = (val: unknown): unknown => {
      if (val && typeof val === 'object' && 'id' in (val as Record<string, unknown>)) {
        return (val as Record<string, unknown>)['id'];
      }
      return val;
    };

    const unwrapped = (val: unknown): string | undefined => {
      const result = unwrap(val);
      return result === undefined || result === null ? undefined : String(result);
    };

    const cleanColumn = (col: Record<string, unknown>) => ({
      mappingFieldName: unwrapped(col['mappingFieldName']),
      fieldName: String(col['fieldName'] ?? ''),
      // type is set programmatically as a plain string — no object wrapping
      type: col['type'] && String(col['type']).trim() ? String(col['type']).trim() : undefined,
      fixedValue: unwrapped(col['fixedValue']),
      // alignment comes from VmsSelect — unwrap the option object to get the plain string
      alignment: (() => {
        const raw = unwrap(col['alignment']);
        const str = raw !== undefined && raw !== null ? String(raw).trim() : '';
        return str || undefined;
      })(),
      padding: col['padding'] === undefined || col['padding'] === null || col['padding'] === '' ? undefined : Number(col['padding']),
      // startValue/endValue are PREFIX/SUFFIX literal strings — keep as-is, no numeric coercion
      startValue: col['startValue'] !== undefined && col['startValue'] !== null && String(col['startValue']).trim() !== '' ? String(col['startValue']).trim() : undefined,
      endValue: col['endValue'] !== undefined && col['endValue'] !== null && String(col['endValue']).trim() !== '' ? String(col['endValue']).trim() : undefined
    });

    return {
      title: value.title,
      fileType: unwrapped(value.fileType) as MisConfig['fileType'],
      fieldSeparation: value.fieldSeparation || '',
      status: value.status?.id ?? value.status,
      columns: (value.columns || []).map(cleanColumn),
      merchants: this.buildMerchantsPayload(),
      fileNamePattern: value.fileNamePattern || ''
    };
  }

  /**
   * Map the selected merchant options into the persisted shape:
   * [{ merchantId, mid, name }].
   * When "All Merchants" is selected, every merchant is persisted explicitly.
   */
  private buildMerchantsPayload(): MerchantRef[] {
    const selected = this.selectedMerchants || [];
    if (selected.length === 0) {
      return [];
    }

    // All Merchants → persist the full merchant list
    if (this.isAllMerchantsSelected()) {
      return this.merchantList.map(m => ({
        merchantId: m._id,
        mid: m.mid || '',
        name: m.name || ''
      }));
    }

    return selected.map(opt => {
      const source = this.merchantList.find(m => String(m._id) === String(opt.id));
      return {
        merchantId: source?._id || String(opt.id),
        mid: source?.mid || '',
        name: source?.name || opt.itemName || ''
      };
    });
  }

  private markFormTouched(group: FormGroup): void {
    Object.keys(group.controls).forEach(key => {
      const control = group.get(key);
      if (control instanceof FormArray) {
        control.controls.forEach(row => {
          if (row instanceof FormGroup) {
            this.markFormTouched(row);
          }
        });
      } else if (control instanceof FormGroup) {
        this.markFormTouched(control);
      } else {
        control?.markAsTouched();
      }
    });
  }

  getFieldError(group: AbstractControl, field: string): string {
    const control = group.get(field);
    if (control && control.errors && control.touched) {
      if (control.errors['required']) {
        return `${this.getFieldLabel(field)} is required`;
      }
    }
    return '';
  }

  get titleError(): string {
    const control = this.titleControl;
    if (control && control.errors && control.touched && control.errors['required']) {
      return 'Title is required';
    }
    return '';
  }

  get fileTypeError(): string {
    const control = this.fileTypeControl;
    if (control && control.errors && control.touched && control.errors['required']) {
      return 'File Type is required';
    }
    return '';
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

  getPageTitle(): string {
    if (this.mode === 'edit') return 'Edit MIS Configuration';
    if (this.mode === 'copy') return 'Copy MIS Configuration';
    return 'Add MIS Configuration';
  }

  getSubmitLabel(): string {
    if (this.isSaving) {
      return this.mode === 'edit' ? 'Updating...' : 'Saving...';
    }
    if (this.mode === 'edit') return 'Update MIS Config';
    if (this.mode === 'copy') return 'Save as New MIS Config';
    return 'Create MIS Config';
  }
}