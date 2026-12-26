import { Component, inject, OnInit, OnChanges, SimpleChanges, ChangeDetectorRef, OnDestroy, input } from '@angular/core';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';

import { VmsInputComponent } from '../../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsButtonComponent } from '../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent } from '../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsDatePickerComponent } from '../../../../shared/components/forms-components/vms-date-picker/vms-date-picker.component';
import { VmsToastComponent } from '../../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { ApiService } from '../../../../shared/services/api.service';
import { environment } from '../../../../../environments/environment';
import { BackendService } from '../../../../shared/services/backend.service';
import { SimpleAccessService } from '../../../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';

@Component({
  selector: 'app-edit-customers',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    VmsInputComponent,
    VmsButtonComponent,
    VmsSelectComponent,
    VmsDatePickerComponent,
    VmsToastComponent
],
  templateUrl: './edit-customers.component.html',
  styleUrl: './edit-customers.component.scss'
})
export class EditCustomersComponent implements OnInit, OnChanges, OnDestroy { //NOSONAR
  readonly customerId = input<string>();
  readonly customerData = input<any>();
  readonly isEditMode = input<boolean>(false);
  readonly onClose = input<() => void>();
  readonly onSave = input<(customer: any) => void>();

  customerForm!: FormGroup;
  isLoading = false;
  merchantList: any[] = [];
  formInitialized = false;

  // Toast properties - following KYC configuration pattern
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  private readonly apiService = inject(ApiService);
  private readonly fb = inject(FormBuilder);
  private readonly API_URL = environment.apiUrl;
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly backendService = inject(BackendService);

  // Dropdown options
  merchantOptions: any[] = [];
  titleOptions = [
    { id: 'Mr', itemName: 'Mr' },
    { id: 'Mrs', itemName: 'Mrs' },
    { id: 'Miss', itemName: 'Miss' }
  ];

  genderOptions = [
    { id: 'Male', itemName: 'Male' },
    { id: 'Female', itemName: 'Female' }
  ];

  constructor() {
    this.initializeForm();
  }
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  addAccess: boolean = false;
  editAccess: boolean = false;
  ngOnInit(): void {

    this.loadMerchantsList();

  }

  ngOnChanges(changes: SimpleChanges): void {
    // Handle edit mode changes
    const isEditMode = this.isEditMode();
    if (changes['isEditMode']) {
      if (isEditMode) {
        // Check edit access when entering edit mode
        this.simpleAccessService.getData("Payouts", "Customer").pipe(takeUntil(this.destroy$)).subscribe(data => {
          if (data?.access?.includes("Edit")) {
            this.editAccess = true;
          }
        });
      } else {
        // Reset form when switching to create mode
        this.initializeForm();
        this.formInitialized = false;
      }
    }

    // Handle customer data changes for edit mode
    if (changes['customerData'] && this.customerData() && isEditMode) {
      // Wait for merchants list to be loaded before populating
      if (this.merchantOptions.length > 0) {
        this.populateFormWithCustomerData();
      }
    }
  }

  ngOnDestroy(): void {
    // Clean up form state
    this.resetForm();
  }

  private initializeForm(): void {
    this.customerForm = this.fb.group({
      merchant: ['', Validators.required],
      title: ['', Validators.required],
      first_name: ['', Validators.required],
      last_name: ['', Validators.required],
      email: ['', [Validators.required, Validators.email]],
      mobile_no: ['', [Validators.required, Validators.pattern(/^\d+$/)]],
      dob: [''],
      gender: [''],
      address1: ['', Validators.required],
      address2: [''],
      city: ['', Validators.required],
      state: ['', Validators.required],
      pin_code: ['']
    });

    this.resetFormState();
  }

  private resetFormState(): void {
    this.customerForm.markAsUntouched();
    this.customerForm.markAsPristine();
  }

  private resetForm(): void {
    if (this.customerForm) {
      this.customerForm.reset();
      this.resetFormState();
    }
    this.formInitialized = false;
  }

  // Public method to reset form - called from parent component
  public resetFormData(): void {
    this.resetForm();
  }

  private populateFormWithCustomerData(): void {
    const customerData = this.customerData();
    if (customerData) {
      // Helper to find option by ID
      const findOption = (options: any[], id: string) => options.find(opt => opt.id === id);

      this.customerForm.patchValue({
        merchant: findOption(this.merchantOptions, customerData.merchant) || customerData.merchant || '',
        title: findOption(this.titleOptions, customerData.title) || customerData.title || '',
        first_name: customerData.first_name || '',
        last_name: customerData.last_name || '',
        email: customerData.email || '',
        mobile_no: customerData.mobile_no || '',
        dob: customerData.dob || '',
        gender: findOption(this.genderOptions, customerData.gender) || customerData.gender || '',
        address1: customerData.address1 || '',
        address2: customerData.address2 || '',
        city: customerData.city || '',
        state: customerData.state || '',
        pin_code: customerData.pin_code || ''
      });

      this.cdr.detectChanges();
    }
  }

  loadMerchantsList(): void {
    this.apiService.get(`${this.API_URL}/merchant/merchant/getMerchantList`).subscribe({
      next: (response: any) => {
        this.handleMerchantsListSuccess(response);
      },
      error: (error) => {
        this.handleMerchantsListError(error);
      }
    });
  }

  private handleMerchantsListSuccess(response: any): void {
    if (response.status && response.data) {
      this.merchantList = response.data;
      this.merchantOptions = this.merchantList.map(merchant => ({
        id: merchant._id,
        itemName: merchant.name
      }));

      // Populate form data after merchants are loaded if in edit mode
      if (this.isEditMode() && this.customerData()) {
        setTimeout(() => {
          this.populateFormWithCustomerData();
        }, 50);
      }
      this.cdr.detectChanges();
    }
  }

  private handleMerchantsListError(error: any): void {
    console.error('Error loading merchants:', error);
    this.showErrorToast("Failed to load merchants list");
  }

  // Transform form data to extract values from select objects
  private transformFormData(formValue: any): any {
    const transformedData = { ...formValue };

    // Extract id values from select components using a mapping approach
    const selectFields = ['merchant', 'title', 'gender'];
    selectFields.forEach(field => {
      if (typeof transformedData[field] === 'object' && transformedData[field]?.id) {
        transformedData[field] = transformedData[field].id;
      }
    });

    return transformedData;
  }

  onSubmit(): void {
    if (this.customerForm.valid) {
      this.isLoading = true;

      // Transform the form data to extract string values from objects
      const transformedData = this.transformFormData(this.customerForm.value);

      // Add _id for edit mode
      const customerId = this.customerId();
      const requestData = this.isEditMode() && customerId
        ? { ...transformedData, _id: customerId }
        : transformedData;

      this.backendService.create(requestData, "merchant_customer").subscribe({
        next: (response: any) => {
          this.handleSubmitSuccess(response);
        },
        error: (error) => {
          this.handleSubmitError(error);
        }
      });
    } else {
      this.markFormGroupTouched();
      this.showErrorToast("Please fill in all required fields correctly");
    }
  }

  private handleSubmitSuccess(response: any): void {
    if (response.status) {
      this.showSuccessToast(`Customer ${this.isEditMode() ? 'updated' : 'created'} successfully!`);
      const onSave = this.onSave();
      if (onSave) {
        onSave(response.data);
      }
      setTimeout(() => {
        this.handleClose();
      }, 1000); // Allow time to see the success message
    } else {
      this.showErrorToast("Failed to save customer. Please try again.");
    }
    this.isLoading = false;
  }

  private handleSubmitError(error: any): void {
    console.error('Error saving customer:', error);
    this.showErrorToast("Failed to save customer. Please try again.");
    this.isLoading = false;
  }

  handleClose(): void {
    const onClose = this.onClose();
    if (onClose) {
      onClose();
    }
  }

  private markFormGroupTouched(): void {
    Object.keys(this.customerForm.controls).forEach(key => {
      this.customerForm.get(key)?.markAsTouched();
    });
  }

  getFormError(fieldName: string): string {
    const control = this.customerForm.get(fieldName);
    if (control?.errors && control?.touched) {
      return this.getErrorMessage(control.errors, fieldName);
    }
    return '';
  }

  private getErrorMessage(errors: any, fieldName: string): string {
    if (errors['required']) {
      return `${this.getFieldDisplayName(fieldName)} is required`;
    }
    if (errors['email']) {
      return 'Please enter a valid email address';
    }
    if (errors['pattern']) {
      return 'Please enter a valid mobile number';
    }
    return '';
  }

  private getFieldDisplayName(fieldName: string): string {
    const fieldNames: Record<string, string> = {
      'merchant': 'Merchant',
      'title': 'Title',
      'first_name': 'First Name',
      'last_name': 'Last Name',
      'email': 'Email',
      'mobile_no': 'Mobile Number',
      'address1': 'Address 1',
      'city': 'City',
      'state': 'State'
    };
    return fieldNames[fieldName] || fieldName;
  }

  // Toast methods - consolidated to reduce duplication
  private displayToast(message: string, type: "success" | "error" | "warning" | "info"): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showSuccessToast(message: string): void {
    this.displayToast(message, "success");
  }

  private showErrorToast(message: string): void {
    this.displayToast(message, "error");
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  isFieldInvalid(fieldName: string): boolean {
    const control = this.customerForm.get(fieldName);
    return !!(control && control.invalid && control.touched);
  }
}

