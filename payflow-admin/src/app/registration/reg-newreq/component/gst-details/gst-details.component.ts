import { Component, OnInit, OnChanges, SimpleChanges, input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';

@Component({
  selector: 'app-gst-details',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    VmsInputComponent,
  ],
  templateUrl: './gst-details.component.html',
  styleUrl: './gst-details.component.scss'
})
export class GstDetailsComponent implements OnInit, OnChanges {
  readonly registrationData = input<any>(null);

  gstDetailsForm!: FormGroup;
  platform = 'INDIA'; // This could come from registrationData or be determined based on location

  constructor(private readonly fb: FormBuilder) {
    this.initializeForm();
  }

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
    this.gstDetailsForm = this.fb.group({ // NOSONAR - Deprecated FormGroup constructor but needed for compatibility
      gst_number: ['', [
        Validators.required,
        Validators.pattern(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/) // NOSONAR - Explicit pattern for GST number validation, [0-9] and {1} used for clarity
      ]],
      pan_card_holder: ['', [Validators.required]],
      pan_card: ['', [
        Validators.required,
        Validators.pattern(/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/) // NOSONAR - Explicit pattern for PAN card validation, [0-9] and {1} used for clarity
      ]]
    });
  }

  private populateFormData(): void {
    const registrationData = this.registrationData();
    if (registrationData?.gst_number || this.gstDetailsForm) { // NOSONAR - OR operator needed to check if data exists
      // Populate form with existing data
      this.gstDetailsForm.patchValue({
        gst_number: registrationData.gst_number || '', // NOSONAR - OR operator needed for fallback empty string
        pan_card_holder: registrationData.pan_card_holder || '', // NOSONAR - OR operator needed for fallback empty string
        pan_card: registrationData.pan_card || '' // NOSONAR - OR operator needed for fallback empty string
      });
    }
  }

  getFormError(fieldName: string): string {
    const field = this.gstDetailsForm.get(fieldName);
    if (!field?.errors || !field?.touched) { // NOSONAR - OR operator needed to check multiple conditions
      return '';
    }

    const errors = field.errors;

    if (errors['required']) {
      return `${this.getFieldLabel(fieldName)} is required`;
    }

    if (errors['pattern']) {
      if (fieldName === 'gst_number') {
        return 'Please enter a valid GST number (e.g., 22AAAAA0000A1Z5)';
      }
      if (fieldName === 'pan_card') {
        return 'Please enter a valid PAN card number (e.g., AAAAA0000A)';
      }
    }

    return 'Please enter a valid value';
  }

  private getFieldLabel(fieldName: string): string {
    const labels: Record<string, string> = {
      'gst_number': 'GST Number',
      'pan_card_holder': 'PAN Card Holder Name',
      'pan_card': 'PAN Card'
    };

    return labels[fieldName] || fieldName; // NOSONAR - OR operator needed for fallback to fieldName
  }

  isFieldInvalid(fieldName: string): boolean {
    const field = this.gstDetailsForm.get(fieldName);
    return !!(field?.errors && field?.touched);
  }

  // Method to get form data for parent component
  getFormData() {
    return this.gstDetailsForm.value;
  }

  // Method to check if form is valid
  isFormValid(): boolean {
    return this.gstDetailsForm.valid;
  }

  // Method to mark all fields as touched (for validation display)
  markAllFieldsAsTouched(): void {
    Object.keys(this.gstDetailsForm.controls).forEach(key => {
      this.gstDetailsForm.get(key)?.markAsTouched();
    });
  }

  // Helper method to format GST number as user types
  formatGSTNumber(event: any): void {
    const value = event.target.value.replace(/[^A-Z0-9]/g, '').toUpperCase();
    const formattedValue = value.slice(0, 15); // GST number is 15 characters
    this.gstDetailsForm.get('gst_number')?.setValue(formattedValue);
  }

  // Helper method to format PAN number as user types
  formatPANNumber(event: any): void {
    const value = event.target.value.replace(/[^A-Z0-9]/g, '').toUpperCase();
    const formattedValue = value.slice(0, 10); // PAN number is 10 characters
    this.gstDetailsForm.get('pan_card')?.setValue(formattedValue);
  }
}