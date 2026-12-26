import { Component, OnInit, OnChanges, SimpleChanges, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSpinnerComponent } from '../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';

@Component({
  selector: 'app-bank-account',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    VmsInputComponent,
    VmsSpinnerComponent
  ],
  templateUrl: './bank-account.component.html',
  styleUrl: './bank-account.component.scss'
})
export class BankAccountComponent implements OnInit, OnChanges {
  readonly registrationData = input<any>(null);

  bankAccountForm!: FormGroup;
  platform = 'INDIA'; // This could come from registrationData or be determined based on location

  constructor(private readonly fb: FormBuilder) {
    this.initializeForm();
  }

  isLoading = false;
  ngOnInit(): void {
    this.initializeForm();
    this.populateFormData();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['registrationData'] && this.registrationData()) {
      this.populateFormData();
    }
  }

  private initializeForm(): void {
    this.isLoading = true;
    this.bankAccountForm = this.fb.group({ // NOSONAR - Deprecated FormGroup constructor but needed for compatibility
      bank_acc_holder_name: ['', [Validators.required]],
      bank_ifsc: ['', [Validators.required, Validators.pattern(/^[A-Z]{4}0[A-Z0-9]{6}$/)]],
      bank_acc_number: ['', [Validators.required]],
      bank_acc_number_confirm: ['', [Validators.required]]
    }, {
      validators: this.accountNumberMatchValidator
    });
    this.isLoading = false;
  }

  private populateFormData(): void {
    this.isLoading = true;
    const registrationData = this.registrationData();
    if (registrationData?.bank_acc_holder_name || this.bankAccountForm) {
      // Populate form with existing data
      this.bankAccountForm.patchValue({
        bank_acc_holder_name: registrationData.bank_acc_holder_name || '',
        bank_ifsc: registrationData.bank_ifsc || '',
        bank_acc_number: registrationData.bank_acc_number || '',
        bank_acc_number_confirm: registrationData.bank_acc_number || ''
      });
    }
    this.isLoading = false;
  }

  private accountNumberMatchValidator(formGroup: FormGroup) {
    const accountNumber = formGroup.get('bank_acc_number')?.value;
    const confirmAccountNumber = formGroup.get('bank_acc_number_confirm')?.value;

    if (accountNumber && confirmAccountNumber && accountNumber !== confirmAccountNumber) {
      return { accountNumberMismatch: true };
    }

    return null;
  }

  getFormError(fieldName: string): string {
    const field = this.bankAccountForm.get(fieldName);
    if (!field?.errors || !field?.touched) {
      return '';
    }

    const errors = field.errors;

    if (errors['required']) {
      return `${this.getFieldLabel(fieldName)} is required`;
    }

    if (errors['pattern']) {
      if (fieldName === 'bank_ifsc') {
        return 'Please enter a valid IFSC code (e.g., SBIN0000123)';
      }
    }

    if (errors['accountNumberMismatch']) {
      return 'Account numbers do not match';
    }

    return 'Please enter a valid value';
  }

  private getFieldLabel(fieldName: string): string {
    const labels: Record<string, string> = {
      'bank_acc_holder_name': 'Account Holder Name',
      'bank_ifsc': 'IFSC Code',
      'bank_acc_number': 'Account Number',
      'bank_acc_number_confirm': 'Re-enter Account Number'
    };

    return labels[fieldName] || fieldName;
  }

  isFieldInvalid(fieldName: string): boolean {
    const field = this.bankAccountForm.get(fieldName);
    return !!(field?.errors && field?.touched);
  }

  // Method to get form data for parent component
  getFormData() {
    return this.bankAccountForm.value;
  }

  // Method to check if form is valid
  isFormValid(): boolean {
    return this.bankAccountForm.valid;
  }

  // Method to mark all fields as touched (for validation display)
  markAllFieldsAsTouched(): void {
    Object.keys(this.bankAccountForm.controls).forEach(key => {
      this.bankAccountForm.get(key)?.markAsTouched();
    });
  }
}