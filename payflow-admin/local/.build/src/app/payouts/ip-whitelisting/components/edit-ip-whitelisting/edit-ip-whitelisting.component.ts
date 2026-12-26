import { Component, OnInit, OnChanges, SimpleChanges, inject, ChangeDetectorRef, input, output, OnDestroy } from '@angular/core';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule, AbstractControl, ValidationErrors } from '@angular/forms';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent } from '../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';

import { BackendService } from '../../../../shared/services/backend.service';
import { SimpleAccessService } from '../../../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

@Component({
  selector: 'app-edit-ip-whitelisting',
  imports: [ReactiveFormsModule, VmsButtonComponent, VmsSelectComponent, VmsInputComponent],
  templateUrl: './edit-ip-whitelisting.component.html',
  styleUrl: './edit-ip-whitelisting.component.scss'
})
export class EditIpWhitelistingComponent implements OnInit, OnChanges, OnDestroy {
  readonly entryData = input<any>();
  readonly isEditMode = input(false);
  readonly merchantsList = input<any[]>([]);
  readonly onSave = output<any>(); //NOSONAR
  readonly onCancel = output<void>(); //NOSONAR

  ipWhitelistForm!: FormGroup;
  isLoading = false;

  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  private readonly backendService = inject(BackendService);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;

  // Status dropdown options - matching create popup
  statusOptions = [
    { id: 'Active', itemName: 'Active' },
    { id: 'Inactive', itemName: 'Inactive' }
  ];

  selectedStatus: any = { id: 'Active', itemName: 'Active' };

  // IPv4 validation regex
  private readonly IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

  // Custom validator for IPv4 addresses
  private ipv4Validator = (control: AbstractControl): ValidationErrors | null => {
    if (!control.value) return null;
    const value = control.value as string;
    if (!this.IPV4_REGEX.test(value)) {
      return { invalidIp: true };
    }
    return null;
  };

  // Strip non-IP characters
  sanitizeIpInput(): void {
    const control = this.ipWhitelistForm.get('ip_address');
    if (!control) return;
    const raw = control.value as string || '';
    const cleaned = raw.replace(/[^0-9.]/g, '');
    if (cleaned !== raw) {
      control.setValue(cleaned, { emitEvent: false });
    }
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
      setTimeout(() => {
        this.ipWhitelistForm.get('ip_address')?.setValue(cleaned);
      }, 0);
    }
  }

  constructor(private readonly fb: FormBuilder) {
    this.initializeForm();
  }

  ngOnInit(): void {
    this.simpleAccessService.getData("Payouts", "IP Whitelisting").pipe(takeUntil(this.destroy$)).subscribe(data => {
      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['entryData']) {
      this.resetForm();
      const entryData = this.entryData();
      if (entryData) {
        this.populateForm();
      }
    }
  }

  private initializeForm(): void {
    this.ipWhitelistForm = this.fb.group({
      ip_address: ['', [Validators.required, this.ipv4Validator]],
      status: ['', [Validators.required]]
    });
  }

  private resetForm(): void {
    this.ipWhitelistForm.reset();
    this.selectedStatus = { id: 'Active', itemName: 'Active' };
    this.ipWhitelistForm.markAsPristine();
    this.ipWhitelistForm.markAsUntouched();
  }

  private populateForm(): void {
    const entryData = this.entryData();
    if (!entryData) return;

    // Determine IP address value from entry data
    const ipAddress = entryData.value || entryData.ip_address || entryData.single_ip || '';

    // Determine status from entry data
    const rawStatus = entryData.status;
    let statusValue = 'Active';
    if (rawStatus === 'Inactive' || rawStatus === 'inactive' || rawStatus === false) {
      statusValue = 'Inactive';
    } else if (rawStatus === 'Active' || rawStatus === 'active' || rawStatus === true) {
      statusValue = 'Active';
    }

    this.selectedStatus = { id: statusValue, itemName: statusValue };

    this.ipWhitelistForm.patchValue({
      ip_address: ipAddress,
      status: this.selectedStatus
    });

    this.cdr.detectChanges();
  }

  onStatusChange(selected: any): void {
    if (selected) {
      this.selectedStatus = selected;
      this.ipWhitelistForm.patchValue({ status: selected }, { emitEvent: false });
    }
  }

  onSubmit(): void {
    if (!this.ipWhitelistForm.valid) {
      this.markFormGroupTouched();
      return;
    }

    this.isLoading = true;
    const submitData = this.prepareSubmitData();
    this.submitToBackend(submitData);
  }

  private prepareSubmitData(): any {
    const formValue = this.ipWhitelistForm.value;
    const entryData = this.entryData();

    const statusValue = typeof formValue.status === 'object'
      ? formValue.status.id || formValue.status.itemName
      : formValue.status;

    const submitData: any = {
      value: (formValue.ip_address || '').trim(),
      status: statusValue,
      type: 'single',
      merchant: entryData?.merchant || '',
      merchant_id: entryData?.merchant_id || ''
    };

    // Include _id for edit mode
    if (this.isEditMode() && entryData?._id) {
      submitData._id = entryData._id;
    }

    return submitData;
  }

  private submitToBackend(submitData: any): void {
    this.backendService.create(submitData, 'ip_whitelisting').subscribe({
      next: (response: any) => this.handleSubmitSuccess(response),
      error: (err: any) => this.handleSubmitError(err)
    });
  }

  private handleSubmitSuccess(response: any): void {
    this.isLoading = false;

    if (response?.status) {
      const message = this.isEditMode()
        ? 'IP whitelisting entry updated successfully!'
        : 'IP whitelisting entry created successfully!';
      this.onSave.emit({ status: true, message });
    } else {
      this.onSave.emit({ status: false, message: 'Failed to save IP whitelisting entry' });
    }
  }

  private handleSubmitError(err: any): void {
    console.error('API error:', err);
    this.onSave.emit({ status: false, message: 'Failed to save IP whitelisting entry' });
    this.isLoading = false;
  }

  onCancelClick(): void {
    this.resetForm();
    this.onCancel.emit();
  }

  private markFormGroupTouched(): void {
    Object.keys(this.ipWhitelistForm.controls).forEach(key => {
      const control = this.ipWhitelistForm.get(key);
      control?.markAsTouched();
    });
  }

  getFieldError(fieldName: string): string {
    const control = this.ipWhitelistForm.get(fieldName);
    if (control && control.errors && control.touched) {
      if (control.errors['required']) {
        return `${fieldName === 'ip_address' ? 'IP Address' : 'Status'} is required`;
      }
      if (control.errors['invalidIp']) {
        return 'Please enter a valid IPv4 address';
      }
    }
    return '';
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
