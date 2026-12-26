import { Component, OnInit, OnChanges, SimpleChanges, inject, input, output } from '@angular/core';
import { VmsInputComponent } from '../../../../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../../../../../shared/components/forms-components/vms-button/vms-button.component';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../../../../../../../shared/services/api.service';

@Component({
  selector: 'app-edit-ip-rule',
  imports: [VmsInputComponent, VmsSelectComponent, VmsButtonComponent, FormsModule],
  templateUrl: './edit-ip-rule.component.html',
  styleUrl: './edit-ip-rule.component.scss'
})
export class EditIpRuleComponent implements OnInit, OnChanges {
  ipAddress = "";
  rangeEnd = "";
  rangeEndError = "";
  ipStatus: any = { id: 'Active', itemName: 'Active' };
  inputError = "";
  isSaving = false;

  readonly editData = input<any>(null);
  readonly id = input<string | null>(null);
  readonly type = input<string>("whitelistipaddress");
  readonly isPayout = input<boolean>(false);
  readonly onCancel = output<any>();
  readonly onSave = output<any>();
  private readonly apiService = inject(ApiService);

  originalIndex: number = -1;

  // Match create popup options: Active / Inactive
  ipStatusOptions = [
    { id: 'Active', itemName: 'Active' },
    { id: 'Inactive', itemName: 'Inactive' }
  ];

  // IPv4 validation regex
  private readonly IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

  // Error shown when the new IP/range overlaps an existing IP range
  private readonly OVERLAP_ERROR = "IP already exists";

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
    const editData = this.editData();
    const fullData = editData.fullData || editData;

    // Pre-fill IP address
    this.ipAddress = fullData.value || editData.name || "";

    // Pre-fill range end
    this.rangeEnd = fullData.range_end || editData.range_end || "";

    // Pre-fill status (Active/Inactive)
    const rawStatus = fullData.status || editData.status || 'Active';
    let statusValue = 'Active';
    if (rawStatus === 'Inactive' || rawStatus === 'inactive' || rawStatus === false) {
      statusValue = 'Inactive';
    }
    this.ipStatus = { id: statusValue, itemName: statusValue };

    this.originalIndex = editData.id - 1;
  }

  private clearInputs(): void {
    this.ipAddress = "";
    this.rangeEnd = "";
    this.rangeEndError = "";
    this.ipStatus = { id: 'Active', itemName: 'Active' };
    this.inputError = "";
    this.originalIndex = -1;
    this.isSaving = false;
  }

  // IP input change handler with sanitization
  onIpChange(value: string): void {
    this.ipAddress = value.replace(/[^0-9.]/g, '');
    this.validateInput();
    if (this.rangeEnd) {
      this.validateRangeEnd();
    }
  }

  // Range End input change handler with sanitization
  onRangeEndChange(value: string): void {
    this.rangeEnd = value.replace(/[^0-9.]/g, '');
    this.validateRangeEnd();
  }

  validateRangeEnd(): void {
    this.rangeEndError = "";
    if (this.rangeEnd) {
      const ip = this.rangeEnd.trim();
      if (!this.IPV4_REGEX.test(ip)) {
        this.rangeEndError = "Please enter a valid IPv4 address.";
      } else if (this.ipAddress && this.IPV4_REGEX.test(this.ipAddress.trim())) {
        if (this.ipToNumber(ip) <= this.ipToNumber(this.ipAddress.trim())) {
          this.rangeEndError = "Range End must be greater than IP Address.";
        }
      }
    }
  }

  private ipToNumber(ip: string): number {
    return ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
  }

  // Keypress filter — prevent invalid chars
  onIpKeypress(event: KeyboardEvent): void {
    const char = event.key;
    if (event.ctrlKey || event.metaKey || event.altKey ||
        ['Backspace', 'Delete', 'Tab', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(char)) {
      return;
    }
    if (!/[0-9.]/.test(char)) {
      event.preventDefault();
    }
  }

  // Handle paste — filter pasted content
  onIpPaste(event: ClipboardEvent): void {
    const pastedText = event.clipboardData?.getData('text') || '';
    const cleaned = pastedText.replace(/[^0-9.]/g, '');
    if (cleaned !== pastedText) {
      event.preventDefault();
      this.ipAddress = cleaned;
      this.validateInput();
      if (this.rangeEnd) {
        this.validateRangeEnd();
      }
    }
  }

  validateInput(): void {
    this.inputError = "";
    if (this.ipAddress) {
      const ip = this.ipAddress.trim();
      if (!this.IPV4_REGEX.test(ip)) {
        this.inputError = "Please enter a valid IPv4 address.";
      }
    }
  }

  // Returns true when the Save button should be disabled (validation failed or empty required field)
  get isSubmitDisabled(): boolean {
    return (
      !this.ipAddress?.trim() ||
      !!this.inputError ||
      !!this.rangeEndError
    );
  }

  closeModal(): void {
    this.clearInputs();
    this.onCancel.emit(undefined);
  }

  validateIPAddress(ip: string): boolean {
    const parts = ip.split('.');
    if (parts.length !== 4) return false;
    return parts.every(part => {
      if (!/^\d{1,3}$/.test(part)) return false;
      const num = Number(part);
      return num >= 0 && num <= 255 && part === String(num);
    });
  }

  save(): void {
    // Sanitize
    if (this.ipAddress) {
      this.ipAddress = this.ipAddress.replace(/[^0-9.]/g, '');
    }

    // Validate
    if (!this.ipAddress) {
      this.inputError = "IP Address is required.";
      return;
    }

    if (!this.IPV4_REGEX.test(this.ipAddress.trim())) {
      this.inputError = "Please enter a valid IPv4 address.";
      return;
    }

    // Validate range end if provided
    if (this.rangeEnd?.trim() && !this.IPV4_REGEX.test(this.rangeEnd.trim())) {
      this.rangeEndError = "Please enter a valid IPv4 address.";
      return;
    }

    this.isSaving = true;
    const status = this.ipStatus?.id || 'Active';

    // Fetch current merchant data and update the specific rule
    this.apiService.get("/merchant/velocity/byid/" + this.id()).subscribe({
      next: (merchant: any) => {
        const monitoringField = this.isPayout() ? 'payout_monitoring' : 'monitoring';
        const monitoring = merchant.data?.[monitoringField] || {};
        const ipAddressList = monitoring[this.type()] || [];

        // Reject the save when the new IP/range overlaps any other existing IP range
        const newStart = this.ipToNumber(this.ipAddress.trim());
        const newEnd = this.rangeEnd?.trim() ? this.ipToNumber(this.rangeEnd.trim()) : newStart;

        const overlapsExistingRange = ipAddressList.some((item: any, index: number) => {
          // Ignore the entry currently being edited (saving it unchanged is allowed)
          if (index === this.originalIndex || !item?.value || !this.IPV4_REGEX.test(item.value)) {
            return false;
          }
          const existingStart = this.ipToNumber(item.value);
          const existingEnd = item.range_end && this.IPV4_REGEX.test(item.range_end)
            ? this.ipToNumber(item.range_end)
            : existingStart;
          // Overlap when the ranges intersect at any point (inclusive bounds)
          return newStart <= existingEnd && newEnd >= existingStart;
        });

        if (overlapsExistingRange) {
          this.isSaving = false;
          this.onSave.emit({ status: false, message: this.OVERLAP_ERROR });
          return;
        }

        // Update the specific IP address at the original index
        if (this.originalIndex >= 0 && this.originalIndex < ipAddressList.length) {
          const entry: any = { value: this.ipAddress.trim(), status };
          if (this.rangeEnd?.trim()) {
            entry.range_end = this.rangeEnd.trim();
          }
          ipAddressList[this.originalIndex] = entry;
        }

        monitoring[this.type()] = ipAddressList;

        const updatePayload: any = {
          _id: this.id(),
          [monitoringField]: monitoring
        };

        this.apiService.post("/base/create", { model: "merchant", data: updatePayload }).subscribe({
          next: (res: any) => {
            this.isSaving = false;
            if (res.status === true || res.data) {
              this.onSave.emit({ status: true, message: "Rule updated successfully" });
              this.closeModal();
            } else {
              this.onSave.emit({ status: false, message: res.message || "Error updating rule" });
            }
          },
          error: (err: any) => {
            this.isSaving = false;
            console.error("Error updating rule:", err);
            this.onSave.emit({ status: false, message: "Error updating rule" });
          }
        });
      },
      error: (err: any) => {
        this.isSaving = false;
        console.error("Error fetching merchant data:", err);
        this.onSave.emit({ status: false, message: "Error fetching merchant data" });
      }
    });
  }
}
