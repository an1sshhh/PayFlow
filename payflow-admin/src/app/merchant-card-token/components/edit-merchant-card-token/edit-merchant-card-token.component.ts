import {
  Component,
  OnInit,
  OnDestroy,
  ChangeDetectorRef,
  OnChanges,
  SimpleChanges,
  input,
  output
} from '@angular/core';

import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';
import { ApiService } from '../../../shared/services/api.service';
import { environment } from '../../../../environments/environment';

// VMS Components
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';

// TypeScript interfaces
interface CardTokenData {
  _id?: string;
  id?: string;
  payflow_id: string;
  customer_id: string;
  reference_id: string;
  card_token: string;
  MID: string;
  mask_card_details: string;
  card_token_exp?: string | Date;
  is_blocked: boolean;
  created_at?: string | Date;
  updated_at?: string | Date;
}

@Component({
  selector: 'app-edit-merchant-card-token',
  standalone: true,
  imports: [
    FormsModule,
    ReactiveFormsModule,
    VmsInputComponent,
    VmsSelectComponent,
    VmsButtonComponent,
    VmsToastComponent
],
  templateUrl: './edit-merchant-card-token.component.html',
  styleUrl: './edit-merchant-card-token.component.scss'
})
export class EditMerchantCardTokenComponent implements OnInit, OnDestroy, OnChanges {
  readonly entityId = input<string>('');
  readonly entityData = input<CardTokenData | null>(null);
  readonly isEdit = input<string>('true');
  readonly type = input<any>();

  readonly onSave = output<CardTokenData>();//NOSONAR
  readonly onCancel = output<void>();//NOSONAR
  readonly onClose = output<void>();//NOSONAR

  // Component state
  isLoading = false;
  isSaving = false;
  cardTokenData: CardTokenData = {
    payflow_id: '',
    customer_id: '',
    reference_id: '',
    card_token: '',
    MID: '',
    mask_card_details: '',
    is_blocked: false
  };

  // Error handling
  errors: { [key: string]: string } = {};

  // Environment
  API_URL = environment.apiUrl;

  // Cleanup
  private readonly destroy$ = new Subject<void>();

  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  // Status options for select
  statusOptions = [
    { id: false, itemName: 'Active' },
    { id: true, itemName: 'Blocked' }
  ];

  constructor(
    private readonly apiService: ApiService,
    private readonly cdr: ChangeDetectorRef
  ) { }

  ngOnInit(): void {
    this.loadCardTokenDetails();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if ((changes['entityId'] && !changes['entityId'].firstChange) ||
      (changes['entityData'] && !changes['entityData'].firstChange)) {
      this.loadCardTokenDetails();
    }
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  loadCardTokenDetails(): void {
    const entityId = this.entityId();
    const entityData = this.entityData();
    if (entityId && entityData) {
      // Edit mode - use passed entity data
      this.loadFromEntityData();
    } else if (entityId && !entityData) {
      // Edit mode - load existing entity from API
      this.loadFromApi();
    } else {
      // Add mode - initialize with empty data
      this.initializeEmptyData();
    }

    this.cdr.detectChanges();
  }

  private loadFromEntityData(): void {
    // Convert string status back to boolean if needed
    let isBlocked = this.entityData()!.is_blocked;
    if (typeof isBlocked === 'string') {
      isBlocked = isBlocked === 'Blocked' || isBlocked === 'true';
    }

    const entityData = this.entityData();
    this.cardTokenData = {
      ...this.entityData()!,
      is_blocked: isBlocked,
      card_token_exp: entityData!.card_token_exp ?
        this.formatDateForInput(new Date(entityData!.card_token_exp)) : ''
    };
    this.isLoading = false;
  }

  private loadFromApi(): void {
    this.isLoading = true;

    const requestData = {
      id: this.entityId(),
      fields: ['payflow_id', 'customer_id', 'reference_id', 'card_token', 'MID', 'mask_card_details', 'card_token_exp', 'is_blocked'],
      model: 'mrt_card_token_details'
    };

    this.apiService.post(`${this.API_URL}/base/find/data/byid`, requestData)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {
          this.handleLoadSuccess(response);
        },
        error: (error: any) => {
          this.handleLoadError(error);
        }
      });
  }

  private handleLoadSuccess(response: any): void {
    if (response?.data) {
      this.cardTokenData = {
        ...response.data,
        card_token_exp: response.data.card_token_exp ?
          this.formatDateForInput(new Date(response.data.card_token_exp)) : ''
      };
    }
    this.isLoading = false;
    this.cdr.detectChanges();
  }

  private handleLoadError(error: any): void {
    this.isLoading = false;
    this.errors['general'] = 'Failed to load card token data';
    this.cdr.detectChanges();
  }

  private initializeEmptyData(): void {
    this.cardTokenData = {
      payflow_id: '',
      customer_id: '',
      reference_id: '',
      card_token: '',
      MID: '',
      mask_card_details: '',
      is_blocked: false
    };
    this.isLoading = false;
  }

  save(event?: Event): void {
    if (event) {
      const button = event.target as HTMLButtonElement;
      if (button) {
        button.disabled = true;
        setTimeout(() => {
          button.disabled = false;
        }, 2000);
      }
    }

    // Clear previous errors
    this.errors = {};

    // Validate required fields
    if (!this.validateForm()) {
      return;
    }

    this.isSaving = true;

    // Prepare data for API
    const saveData = {
      ...this.cardTokenData,
      id: this.entityId() || undefined,
      card_token_exp: this.cardTokenData.card_token_exp ?
        new Date(this.cardTokenData.card_token_exp).toISOString() : null
    };

    if (this.entityId()) {
      // Update existing record
      this.updateCardToken(saveData);
    } else {
      // Create new record
      this.createCardToken(saveData);
    }
  }

  private validateForm(): boolean {
    let isValid = true;

    // Validate required fields
    const requiredFields = [
      { key: 'customer_id', label: 'Customer ID' },
      { key: 'reference_id', label: 'Reference ID' },
      { key: 'card_token', label: 'Card Token' },
      { key: 'MID', label: 'MID' }
    ];

    requiredFields.forEach(field => {
      if (!this.isFieldValid(field.key as keyof CardTokenData)) {
        this.errors[field.key] = `${field.label} is required`;
        isValid = false;
      }
    });

    // Validate card token format (if needed)
    if (this.cardTokenData.card_token && this.cardTokenData.card_token.length < 10) {
      this.errors['card_token'] = 'Card token must be at least 10 characters';
      isValid = false;
    }

    return isValid;
  }

  private isFieldValid(fieldKey: keyof CardTokenData): boolean {
    const value = this.cardTokenData[fieldKey];
    return !!value && String(value).trim() !== '';
  }

  private createCardToken(data: any): void {
    this.saveCardTokenToApi(data, 'created');
  }

  private updateCardToken(data: any): void {
    this.saveCardTokenToApi(data, 'updated');
  }

  private saveCardTokenToApi(data: any, operation: 'created' | 'updated'): void {
    // Clean the data before sending to API
    const cleanData = this.cleanDataForApi(data);

    const requestData = {
      model: 'mrt_card_token_details',
      data: cleanData
    };

    this.apiService.post(`${this.API_URL}/user_management/create`, requestData)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (response: any) => {
          this.handleSaveSuccess(response, operation);
        },
        error: (error: any) => {
          this.handleSaveError(error, operation);
        }
      });
  }

  private cleanDataForApi(data: any): any {
    const cleanData = { ...data };

    // Remove frontend-specific fields
    const fieldsToRemove = ['id', 'is_blocked_display', 'card_token_exp_display', 'created_at_display', 'mask_card_details'];
    fieldsToRemove.forEach(field => delete cleanData[field]);

    return cleanData;
  }

  private handleSaveSuccess(response: any, operation: 'created' | 'updated'): void {
    this.isSaving = false;

    if (response?._id) {
      this.onSave.emit(response);
      this.showSuccessMessage(`Card token ${operation} successfully`);
    } else if (response.status === false) {
      const errorMessage = response.err || response.message || `Failed to ${operation.replace('d', '')} card token`;
      this.errors['general'] = errorMessage;
      this.showErrorToast(errorMessage);
    } else { //NOSONAR
      this.onSave.emit(response);  //NOSONAR
      this.showSuccessMessage(`Card token ${operation} successfully`);
    }
    this.cdr.detectChanges();
  }

  private handleSaveError(error: any, operation: 'created' | 'updated'): void {
    console.error(`Error ${operation.replace('d', 'ing')} card token:`, error);
    this.isSaving = false;
    const errorMessage = error.error?.message || `Failed to ${operation.replace('d', '')} card token`;
    this.errors['general'] = errorMessage;
    this.showErrorToast(errorMessage);
    this.cdr.detectChanges();
  }

  cancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }

  close(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.onClose.emit();
  }

  // Utility methods
  private formatDateForInput(date: Date): string {
    if (!date || isNaN(date.getTime())) return '';
    const offset = date.getTimezoneOffset();
    const localDate = new Date(date.getTime() - offset * 60 * 1000);
    return localDate.toISOString().slice(0, 16); // YYYY-MM-DDTHH:mm
  }

  private showSuccessMessage(message: string): void {
    this.showSuccessToast(message);
  }

  // Event handlers for form fields
  onFieldChange(field: keyof CardTokenData, value: any): void {
    (this.cardTokenData as any)[field] = value;
    this.clearFieldError(field as string);
  }

  onStatusChange(status: { id: boolean; itemName: string }): void {
    this.cardTokenData.is_blocked = status.id;
    this.clearFieldError('is_blocked');
  }

  private clearFieldError(field: string): void {
    if (this.errors[field]) {
      delete this.errors[field];
    }
  }

  // Getter for form validity
  get isFormValid(): boolean {
    return Object.keys(this.errors).length === 0 &&
      !!this.cardTokenData.customer_id &&
      !!this.cardTokenData.reference_id &&
      !!this.cardTokenData.card_token &&
      !!this.cardTokenData.MID;
  }

  get isEditMode(): boolean {
    return !!this.entityId();
  }

  get modalTitle(): string {
    return this.isEditMode ? 'Edit Card Token' : 'Add Card Token';
  }

  // Template helper methods
  getSelectedStatus() {
    return this.statusOptions.find(opt => opt.id === this.cardTokenData.is_blocked) || null;
  }

  getButtonLabel(): string {
    return this.isEditMode ? 'Update Card Token' : 'Create Card Token';
  }

  getButtonDisabled(): boolean {
    return !this.isFormValid || this.isSaving;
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
}


