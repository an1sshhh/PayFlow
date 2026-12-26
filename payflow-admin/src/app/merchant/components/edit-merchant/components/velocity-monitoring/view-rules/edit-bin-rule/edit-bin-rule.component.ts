import { ChangeDetectorRef, Component, OnInit, OnChanges, SimpleChanges, inject, input, output } from '@angular/core';
import { VmsInputComponent } from '../../../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { binSpansOverlap } from '../../../../../../../shared/utils/bin-span';

import { VmsSwitchComponent } from '../../../../../../../shared/components/forms-components/vms-switch/vms-switch.component';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../../../../../shared/services/api.service';



@Component({
  selector: 'app-edit-bin-rule',
  imports: [VmsInputComponent, VmsSelectComponent, VmsButtonComponent, VmsSwitchComponent, FormsModule],
  templateUrl: './edit-bin-rule.component.html',
  styleUrl: './edit-bin-rule.component.scss'
})


export class EditBinRuleComponent implements OnInit, OnChanges {
  binFrom = ""; // used for restrictbinrange
  binTo = "";
  binFromError = ""; // inline validation error for From field
  binToError = "";   // inline validation error for To field
  binType: any = { id: '', itemName: '' }; // used for restrictbinrange
  binSchema: any = { id: '', itemName: '' }; // used for restrictbinrange
  binCardType: any = { id: '', itemName: '' }; // used for restrictbinrange
  binStatus: any = { id: false, itemName: 'Block' };
  binDescription = ""; // used for restrictbinrange
  binDynamicDescriptorSupport = false; // used for restrictbinrange
  readonly editData = input<any>(null);
  readonly id = input<string | null>(null);
  readonly type = input<string>("restrictbinrange");
  readonly isPayout = input<boolean>(false);
  readonly onCancel = output<any>();
  readonly onSave = output<any>();
  private readonly apiService = inject(ApiService);
  private readonly cdr = inject(ChangeDetectorRef);

  // Same messages the Add flow (add-rule) and the server use for a BIN conflict
  private readonly BIN_OVERLAP_RANGE_ERROR =
    "BIN already exists. Please enter a BIN that is not already configured in an existing BIN Range.";
  private readonly BIN_OVERLAP_SINGLE_ERROR =
    "BIN already exists. Please enter a BIN that is not already configured in the System.";

  originalIndex: number = -1;
  isSaving = false; // Loading state for save button

  
  statusOptions = [
    { id: true, itemName: 'Allow' },
    { id: false, itemName: 'Block' },
    { id: 'inactive', itemName: 'Inactive' }
  ];

  binTypeOptions = [
    { id: 'Credit', itemName: 'Credit' },
    { id: 'Debit', itemName: 'Debit' }
  ]
  binSchemaOptions = [
    { id: 'Visa', itemName: 'Visa' },
    { id: 'MasterCard', itemName: 'MasterCard' },
  ]

  binCardTypeOptions = [
    { id: 'POINT', itemName: 'POINT' },
    { id: 'CASH', itemName: 'CASH' }
  ];

  ngOnInit(): void {
    if (this.editData()) {
      this.loadEditData();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['editData']) {
      if (this.editData()) {
        this.loadEditData();
      } else {
        this.clearInputs();
      }
    }
  }

  private loadEditData(): void {
    this.binFrom = String(this.editData().from ?? "");
    this.binTo = String(this.editData().to ?? "");
    // editData.status is the display label: 'Allow', 'Block', or 'Inactive'
    // editData.fullData.status is the raw stored value: true/false/'active'/'blocked'/'inactive'
    const editData = this.editData();
    const raw = editData.fullData?.status ?? editData.status;
    if (raw === 'inactive' || raw === 'Inactive') {
      this.binStatus = { id: 'inactive', itemName: 'Inactive' };
    } else if (raw === true || raw === 'active' || raw === 'Allow') {
      this.binStatus = { id: true, itemName: 'Allow' };
    } else {
      this.binStatus = { id: false, itemName: 'Block' };
    }
    this.binCardType = { id: this.editData().cardType || '', itemName: this.editData().cardType || '' };
    this.binSchema = { id: this.editData().scheme || '', itemName: this.editData().scheme || '' };
    this.binType = { id: this.editData().type || '', itemName: this.editData().type || '' };
    this.binDescription = this.editData().description || "";
    this.binDynamicDescriptorSupport = this.editData().fullData?.dynamic_descriptor_support_bin === true;
    this.originalIndex = this.editData().id - 1;
  }

  private clearInputs(): void {
    this.binFrom = "";
    this.binTo = "";
    this.binFromError = "";
    this.binToError = "";
    this.binStatus = { id: false, itemName: 'Block' };
    this.binCardType = { id: '', itemName: '' };
    this.binSchema = { id: '', itemName: '' };
    this.binType = { id: '', itemName: '' };
    this.binDescription = "";
    this.binDynamicDescriptorSupport = false;
    this.originalIndex = -1;
    this.isSaving = false;
  }

  closeModal(): void {
    this.onCancel.emit(undefined);
  }

  // Validate a single BIN field — must be 6 to 12 numeric digits
  private validateBinField(value: string, fieldLabel: string = 'BIN'): string {
    const val = String(value || '').trim();
    if (!val) {
      return `${fieldLabel} is required`;
    }
    if (!/^[0-9]+$/.test(val)) {
      return `${fieldLabel} must contain only numbers`;
    }
    if (val.length < 6 || val.length > 12) {
      return "BIN must be 6 to 12 digits";
    }
    if (val.startsWith("0")) {
      return `${fieldLabel} cannot start with 0`;
    }
    return "";
  }

  // Live validation handlers bound to (valueChange) on the BIN inputs
  onBinFromChange(val: any): void {
    this.binFrom = String(val ?? "");
    if (this.binFromError) {
      this.binFromError = this.validateBinField(this.binFrom, 'From Card');
    }
  }

  onBinToChange(val: any): void {
    this.binTo = String(val ?? "");
    if (this.binToError) {
      this.binToError = this.validateBinField(this.binTo, 'To Card');
    }
  }

  // Blur handlers — validate on focus lost
  onBinFromBlur(): void {
    this.binFromError = this.validateBinField(this.binFrom, 'From Card');
  }

  onBinToBlur(): void {
    this.binToError = this.validateBinField(this.binTo, 'To Card');
  }

  // Validate BIN range fields — returns true if valid
  private validateBinRange(): boolean {
    this.binFromError = this.validateBinField(this.binFrom, 'From Card');
    this.binToError   = this.validateBinField(this.binTo, 'To Card');

    if (this.binFromError || this.binToError) {
      return false;
    }

    // From and To must have the same number of digits (e.g. 6 & 6, or 9 & 9)
    if (this.binFrom.trim().length !== this.binTo.trim().length) {
      this.binToError = "BIN length not matched";
      return false;
    }

    if (Number(this.binFrom) > Number(this.binTo)) {
      this.binToError = "To Card must be greater than or equal to From Card";
      return false;
    }

    return true;
  }

  // Returns true when the submit button should be disabled
  get isSubmitDisabled(): boolean {
    return !this.binFrom || !String(this.binFrom).trim() || !this.binTo || !String(this.binTo).trim();
  }

  save(): void {
    if (!this.validateBinRange()) {
      return;
    }

    this.isSaving = true;

    const rawStatus = this.binStatus?.id;
    const resolvedStatus = rawStatus === 'inactive' ? 'inactive' : (rawStatus === true);

    const updatedData = {
      from: this.binFrom,
      to: this.binTo,
      status: resolvedStatus,
      cardType: this.binCardType?.id || null,
      scheme: this.binSchema?.id || null,
      type: this.binType?.id || null,
      description: this.binDescription || '',
      dynamic_descriptor_support_bin: this.binDynamicDescriptorSupport
    };

    // Fetch current merchant data and update the specific rule
    this.apiService.get("/merchant/velocity/byid/" + this.id()).subscribe({
      next: (merchant: any) => {
        // Determine which monitoring field to use based on isPayout
        const monitoringField = this.isPayout() ? 'payout_monitoring' : 'monitoring';
        const monitoring = merchant.data?.[monitoringField] || {};
        const binRangeList = monitoring[this.type()] || [];

        // Match by the original 'from' value stored at load time instead of a
        // display-index, so the correct entry is updated regardless of pagination.
        const originalFrom = String(this.editData()?.from ?? '');
        const targetIndex = binRangeList.findIndex(
          (item: any) => String(item.from) === originalFrom
        );
        // Fallback to index-based update if 'from' match fails
        const selfIndex = targetIndex >= 0
          ? targetIndex
          : (this.originalIndex >= 0 && this.originalIndex < binRangeList.length ? this.originalIndex : -1);

        // Same duplicate rules as Add: new-BIN-config merchants may not configure
        // any BIN twice (single or inside a range); legacy merchants may not reuse
        // an existing 'from'. The rule being edited is skipped so it never
        // conflicts with itself.
        const duplicateError = merchant.data?.use_new_bin_config === true
          ? this.findBinOverlapError(binRangeList, selfIndex)
          : (binRangeList.some((item: any, index: number) =>
              index !== selfIndex && String(item.from) === this.binFrom
            ) ? "A rule with this BIN 'From' value already exists." : "");
        if (duplicateError) {
          this.isSaving = false;
          this.onSave.emit({ status: false, message: duplicateError });
          this.cdr.markForCheck();
          return;
        }

        if (selfIndex >= 0) {
          binRangeList[selfIndex] = updatedData;
        }

        monitoring[this.type()] = binRangeList;

        const updatePayload = {
          _id: this.id(),
          [monitoringField]: monitoring,
          updatedata: updatedData
        };
    

        this.apiService.post("/base/create", { model: "merchant", data: updatePayload }).subscribe({
          next: (res: any) => {
           
            if (res.status === true) {
              this.isSaving = false;
              this.onSave.emit({ status: true, message: "Rule updated successfully" });
              this.loadEditData();
              this.closeModal();
            } else {
              this.isSaving = false;
              this.onSave.emit({ status: false, message: res.message || "Error updating rule" });
            }
            this.cdr.markForCheck();
          },
          error: (err: any) => {
            console.error("Error updating rule:", err);
            this.isSaving = false;
            // ApiService rethrows 4xx/5xx as Error(<backend message>), e.g. "BIN already exists..."
            this.onSave.emit({ status: false, message: err?.message || "Error updating rule" });
            this.cdr.markForCheck();
          }
        });
      },
      error: (err: any) => {
        console.error("Error fetching merchant data:", err);
        this.isSaving = false;
        this.onSave.emit({ status: false, message: err?.message || "Error fetching merchant data" });
        this.cdr.markForCheck();
      }
    });
  }

  /**
   * Check the edited BIN span against every other BIN configured for this
   * merchant (the entry at selfIndex is the one being replaced). Returns the
   * message for the first conflict, or "" when the span is free.
   */
  private findBinOverlapError(existingRanges: any[], selfIndex: number): string {
    const from = Number(this.binFrom);
    const to = Number(this.binTo);

    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return "";
    }

    for (let index = 0; index < existingRanges.length; index++) {
      if (index === selfIndex) {
        continue;
      }

      const itemFrom = Number(existingRanges[index]?.from);
      const itemTo = Number(existingRanges[index]?.to);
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

    return "";
  }
}
