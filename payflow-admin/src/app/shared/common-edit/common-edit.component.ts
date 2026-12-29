import { Component, Input, OnInit, OnChanges, SimpleChanges, input, output } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { ApiService } from '../services/api.service';
import { environment } from '../../../environments/environment';

import {
  PfButtonComponent, PfEmptyStateComponent, PfIconComponent, PfInputComponent, PfModalActionsComponent, PfSelectComponent, PfSpinnerComponent,
  PfTextAreaComponent,
} from '../../ui';


export interface EditFieldConfig {
  key: string;
  label: string;
  type: 'text' | 'select' | 'image' | 'textarea';
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  defaultValue?: any;
  options?: { id: any; itemName: string }[];
  validation?: {
    minLength?: number;
    maxLength?: number;
    pattern?: string;
  };
  errorMessages?: {
    required?: string;
    minLength?: string;
    maxLength?: string;
    pattern?: string;
  };
}

export interface EntityConfig {
  entityType: string;
  fields: EditFieldConfig[];
  imageField?: string;
  imagePreviewSize?: string;
  apiEndpoint?: string;
}

@Component({
  selector: 'app-common-edit',
  standalone: true,
  imports: [
    FormsModule, PfButtonComponent, PfEmptyStateComponent, PfIconComponent, PfInputComponent, PfModalActionsComponent, PfSelectComponent,
    PfSpinnerComponent, PfTextAreaComponent,
  ],
  templateUrl: './common-edit.component.html',
  styleUrl: './common-edit.component.scss'
})
export class CommonEditComponent implements OnInit, OnChanges {
  readonly entityId = input<string>('');
  readonly entityData = input<any>(null);
  readonly isEdit = input<string>('true');
  // TODO: Skipped for migration because:
  //  This input is used in a control flow expression (e.g. `@if` or `*ngIf`)
  //  and migrating would break narrowing currently.
  @Input() config: EntityConfig = {
    entityType: 'default',
    fields: []
  };
  readonly entityType = input<string>(''); // Add this missing input property
  readonly onSave = output<any>(); //NOSONAR
  readonly onCancel = output<void>(); //NOSONAR
  readonly modalClose = output<void>(); //NOSONAR
  readonly saveResult = output<any>(); //NOSONAR

  API_URL = environment.apiUrl;
  
  formData: any = {};
  isSaving = false;
  isLoading = false;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' = 'success';

  constructor(private readonly apiService: ApiService) {}

  ngOnInit(): void {
    
    // Check if we're starting in create mode
    const entityId = this.entityId();
    const entityData = this.entityData();
    const isCreateMode = (!entityId || entityId === '') || (entityData === null || entityData === undefined);
    
    if (isCreateMode) {
      this.formData = this.createFreshFormDataObject();
    }
    
    this.loadEntityData();
  }

  ngOnChanges(changes: SimpleChanges): void {
      
    let shouldForceReset = false;
    let resetReason = '';
    
    // Check if entityId changes to empty (switching to create mode)
    if (changes['entityId'] && !changes['entityId'].firstChange) {
      const currentEntityId = changes['entityId'].currentValue;
      const previousEntityId = changes['entityId'].previousValue;
      
      
      // If entityId changes from something to empty/null, it's create mode
      if (previousEntityId && (!currentEntityId || currentEntityId === '')) {
        shouldForceReset = true;
        resetReason = 'EntityId changed to empty';
      }
    }
    
    // Check if entityData changes to null (switching to create mode)
    if (changes['entityData'] && !changes['entityData'].firstChange) {
      const currentEntityData = changes['entityData'].currentValue;
      const previousEntityData = changes['entityData'].previousValue;
      
      
      if (previousEntityData !== null && currentEntityData === null) {
        shouldForceReset = true;
        resetReason = 'EntityData changed to null';
      }
    }
    
    // Also check current state - if both are empty/null, ensure create mode
    if (!shouldForceReset) {
      const entityId = this.entityId();
      const entityData = this.entityData();
      const currentIsCreateMode = (!entityId || entityId === '') && (entityData === null || entityData === undefined);
      if (currentIsCreateMode && (changes['entityId'] || changes['entityData'])) {
        shouldForceReset = true;
        resetReason = 'Current state is create mode';
      }
    }
    
    // Force complete reset when switching to create mode
    if (shouldForceReset) {
      this.forceCompleteReset();
      return;
    }
    
    // For other changes, reload entity data normally
    if ((changes['entityId'] && !changes['entityId'].firstChange) || 
        (changes['entityData'] && !changes['entityData'].firstChange) ||
        (changes['config'] && !changes['config'].firstChange)) {
      this.loadEntityData();
    }
    
  }

  loadEntityData(): void {
    
    // Check for create mode first (empty/null entityId OR null entityData)
    const entityId = this.entityId();
    const entityData = this.entityData();
    const isCreateMode = (!entityId || entityId === '') || (entityData === null || entityData === undefined);
    
    if (isCreateMode) {
      this.isLoading = false;
      this.formData = this.createFreshFormDataObject();
      return;
    }
    
    const entityIdValue = this.entityId();
    const entityDataValue = this.entityData();
    if (entityIdValue && entityDataValue) {
      // Edit mode - use passed entity data (no API call needed)
      this.formData = { ...entityDataValue }; // Create a copy to avoid modifying original data
      this.isLoading = false;
      
      // Force refresh any existing images to bypass cache
      setTimeout(() => {
        this.config.fields.forEach(field => {
          if (field.type === 'image' && this.formData[field.key]) {
            this.refreshImagePreview(field.key);
          }
        });
      }, 100);
    } else if (entityIdValue && !entityDataValue) {
      // Edit mode - load existing entity from API (fallback)
      this.isLoading = true;
      const fieldNames = this.config.fields.map(field => field.key);
      
      let req = {
        id: entityIdValue,
        fields: fieldNames,
        model: this.config.entityType
      };
      
      this.apiService.post(`${this.API_URL}/base/find/data/byid`, req).subscribe({
        next: (response: any) => {
          this.formData = response.data || response;
          this.isLoading = false;
          
          // Force refresh any existing images to bypass cache
          setTimeout(() => {
            this.config.fields.forEach(field => {
              if (field.type === 'image' && this.formData[field.key]) {
                this.refreshImagePreview(field.key);
              }
            });
          }, 100);
        },
        error: (error: any) => {
          console.error('Error loading entity data:', error);
          this.isLoading = false;
          // Initialize empty entity for error case
          this.formData = this.createFreshFormDataObject();
        }
      });
    }
  }

  initializeEmptyEntity(): void {
    
    // Use the fresh object creation method to ensure clean state
    this.formData = this.createFreshFormDataObject();
    
  }

  onImageSelect(event: any, fieldKey: string): void {
    
    const file = event.target.files[0];
    if (file) {
      // Validate file type
      if (!file.type.startsWith('image/')) {
        this.showErrorToast('Please select a valid image file (PNG, JPG, GIF, etc.)');
        return;
      }

      // Validate file size (5MB limit)
      if (file.size > 5 * 1024 * 1024) {
        this.showErrorToast('Image file size must be less than 5MB');
        return;
      }

      const reader = new FileReader();
      reader.onload = (e: any) => {
        const previewId = `${fieldKey}Preview`;
        const imgElement = document.getElementById(previewId) as HTMLImageElement;
        if (imgElement) {
          imgElement.src = e.target.result;
          imgElement.style.display = 'block';
          imgElement.style.maxWidth = this.config.imagePreviewSize || '200px';
          imgElement.style.height = 'auto';
        } else {
          console.error(`Preview element not found for ${fieldKey}Preview`);
        }
      };
      reader.onerror = (e) => {
        console.error(`FileReader error for ${fieldKey}:`, e);
        this.showErrorToast('Error reading the image file');
      };
      reader.readAsDataURL(file);
      
      // Store the file for upload - this will trigger FormData usage
      this.formData[`${fieldKey}File`] = file;
      // Mark that we have an image selected (important for edit mode)
      this.formData[`${fieldKey}_hasFile`] = true;
      
      // Clear any existing image data to ensure new image takes precedence
      if (this.formData[fieldKey]) {
        // Keep the original field value for backend reference but mark for replacement
        this.formData[`${fieldKey}_replaced`] = true;
      }
      
    } else {
      console.warn(`No file selected for ${fieldKey}`);
    }
  }

  /** Sentence case: "Bank Code" shows as "Bank code", "UPI Code" as "UPI code". */
  labelOf(field: EditFieldConfig): string {
    return field.label.replace(/ [A-Z](?=[a-z])/g, letter => letter.toLowerCase());
  }

  isFieldRequired(field: EditFieldConfig): boolean {
    return field.required === true;
  }

  isFieldDisabled(field: EditFieldConfig): boolean {
    return this.isEdit() === 'false' || field.disabled === true;
  }

  getFieldPlaceholder(field: EditFieldConfig): string {
    return field.placeholder || `Enter ${field.label.toLowerCase()}`; // NOSONAR
  }

  save(): void {
    if (!this.formData) return;

    // Validate required fields
    const missingFields = this.config.fields
      .filter(field => field.required && (!this.formData[field.key] || this.formData[field.key] === ''))
      .map(field => field.label);

    if (missingFields.length > 0) {
      this.showErrorToast(`Please fill in the following required fields: ${missingFields.join(', ')}`);
      return;
    }

    this.isSaving = true;
    
    // Check if we have any image files to process (new files or updated files)
    const imageFields = this.config.fields.filter(field => 
      field.type === 'image' && (
        this.formData[`${field.key}File`] || // New file selected
        this.formData[`${field.key}_hasFile`] // File selection flag
      )
    );

    if (imageFields.length > 0) {
      // Use FormData for file uploads (including when updating images)
      this.saveWithFormData(imageFields);
    } else {
      // Use regular JSON for non-file data
      this.saveWithJsonData();
    }
  }

  private saveWithFormData(imageFields: EditFieldConfig[]): void {
    const formData = new FormData();
    
    // Add all non-file fields to FormData
    this.config.fields.forEach(field => {
      if (field.type !== 'image') {
        let value = this.formData[field.key];
        
        // Handle status field boolean conversion
        if (field.type === 'select' && field.key === 'status') {
          value = typeof value === 'object' ? value.id : value;
          value = value ? 'true' : 'false';
        }
        
        formData.append(field.key, (value !== undefined && value !== null) ? String(value) : '');
      }
    });
    
    // Add image files - validate that files exist
    let actualImageFiles = 0;
    imageFields.forEach(field => {
      const file = this.formData[`${field.key}File`];
      if (file && file instanceof File) {
        formData.append(field.key, file);
        actualImageFiles++;
      } else {
        console.warn(`Image field ${field.key} detected but no valid file found:`, {
          file: file,
          fileType: typeof file,
          hasFile: !!this.formData[`${field.key}File`],
          hasFlag: !!this.formData[`${field.key}_hasFile`]
        });
        // Still count it if we have the flag - might be a timing issue
        if (this.formData[`${field.key}_hasFile`]) {
          // Don't increment actualImageFiles but continue processing
        }
      }
    });
    
    // Only fallback to JSON if we truly have no image data at all
    if (actualImageFiles === 0 && !imageFields.some(field => this.formData[`${field.key}_hasFile`])) {
      console.error('No actual image files found and no image flags, falling back to JSON save');
      this.saveWithJsonData();
      return;
    }
    
    // Add entity-specific fields
    this.addEntitySpecificFieldsToFormData(formData);
    
    // Add ID if editing
    const entityId = this.entityId();
    if (entityId && this.isEdit() === 'true') {
      formData.append('_id', entityId);
    }
        
    // Use FormData endpoint
    const apiEndpoint = `${this.API_URL}/base/create/${this.config.entityType}`;
    this.apiService.post(apiEndpoint, formData).subscribe({
      next: (response: any) => this.handleSaveResponse(response),
      error: (error: any) => this.handleSaveError(error)
    });
  }

  private saveWithJsonData(): void {
    // Prepare data for API
    const dataToSave = { ...this.formData };
    
    // Handle special field processing
    this.config.fields.forEach(field => {
      if (field.type === 'select' && field.key === 'status') {
        // Handle status - the select returns boolean directly, not object with id
        const statusValue = typeof this.formData[field.key] === 'object' 
          ? this.formData[field.key].id 
          : this.formData[field.key];
        dataToSave[field.key] = statusValue;
      }
    });

    // Handle entity-specific requirements
    this.addEntitySpecificFields(dataToSave);

    // Add ID if editing existing entity
    const entityId = this.entityId();
    if (entityId && this.isEdit() === 'true') {
      dataToSave._id = entityId;
    }

    // Clean up any remaining file references and temporary flags
    Object.keys(dataToSave).forEach(key => {
      if (key.endsWith('File') || key.endsWith('_hasFile') || key.endsWith('_replaced')) {
        delete dataToSave[key];
      }
    });

    let req = {
      model: this.config.entityType,
      data: dataToSave
    };

    const apiEndpoint = this.config.apiEndpoint || `${this.API_URL}/base/create`;
    this.apiService.post(apiEndpoint, req).subscribe({
      next: (response: any) => this.handleSaveResponse(response),
      error: (error: any) => this.handleSaveError(error)
    });
  }

  /**
   * Add entity-specific required fields to FormData
   */
  private addEntitySpecificFieldsToFormData(formData: FormData): void {
    switch (this.config.entityType) {
      case 'cards':
        formData.append('type', this.entityType() || 'DC');
        break;
        
      case 'banks':
      case 'wallets':
      case 'upi':
        // No additional fields required currently
        break;
        
      default:
        console.warn(`Unknown entity type: ${this.config.entityType}`);
        break;
    }
  }

  /**
   * Add entity-specific required fields based on entity type (for JSON data)
   * This method handles different entity requirements dynamically
   */
  private addEntitySpecificFields(dataToSave: any): void {
    switch (this.config.entityType) {
      case 'cards':
        // Cards require a 'type' field (DC, CC, etc.)
        dataToSave.type = this.entityType() || 'DC';
        break;
        
      case 'banks':
      case 'wallets':
      case 'upi':
        // No additional fields required currently
        break;
        
      default:
        console.warn(`Unknown entity type: ${this.config.entityType}`);
        break;
    }
  }

  private handleSaveResponse(response: any): void {
    this.isSaving = false;
    
    // Check if save was successful
    const isSuccess = response.success !== false && response.status !== false;
    
    // Emit both events for backward compatibility
    this.onSave.emit(response);
    this.saveResult.emit({
      success: isSuccess,
      status: isSuccess,
      message: response.message || (isSuccess ? 'Entity saved successfully' : 'Save failed'),
      data: response.data || response
    });
    
    if (isSuccess) {
      // Clear image-related temporary data after successful save
      this.config.fields.forEach(field => {
        if (field.type === 'image') {
          // If we had a file upload, refresh the preview to show the new image
          if (this.formData[`${field.key}File`]) {
            
            // Clear the file selection data
            delete this.formData[`${field.key}File`];
            delete this.formData[`${field.key}_hasFile`];
            delete this.formData[`${field.key}_replaced`];
            
            // Force refresh the image by updating the preview element
            setTimeout(() => {
              const previewElement = document.getElementById(`${field.key}Preview`) as HTMLImageElement;
              if (previewElement) {
                // Generate new URL with cache-busting timestamp
                const timestamp = new Date().getTime();
                const entityId = this.entityId() || this.formData?._id;
                if (entityId && this.formData?.[field.key]) {
                  const newImageUrl = `${this.API_URL}/base/get/image/preview/${this.config.entityType}/${field.key}/${entityId}?t=${timestamp}`;
                  previewElement.src = newImageUrl;
                }
              }
            }, 100); // Small delay to ensure the save is completely processed
          } else {
            // Just clean up flags for non-file saves
            delete this.formData[`${field.key}File`];
            delete this.formData[`${field.key}_hasFile`];
            delete this.formData[`${field.key}_replaced`];
          }
        }
      });
      
      // Show success toast and close modal with slight delay for image processing
      this.showSuccessToast('Entity saved successfully');
      
      // Close modal after a short delay to allow for any image processing
      setTimeout(() => {
        // TODO: The 'emit' function requires a mandatory void argument
        this.modalClose.emit();
      }, 100);
    } else {
      // Handle partial success or failure
      this.showErrorToast(response.message || 'Save failed, please try again');
    }
  }

  private handleSaveError(error: any): void {
    console.error('Error saving entity:', {
      error: error,
      entityType: this.config.entityType,
      entityId: this.entityId(),
      hasImageFields: this.config.fields.some(f => f.type === 'image'),
      formDataKeys: Object.keys(this.formData)
    });
    
    this.isSaving = false;
    
    const errorMessage = error?.error?.message || error?.message || 'Failed to save entity';
    
    // Emit both events for backward compatibility
    this.onSave.emit({
      success: false,
      status: false,
      error: true,
      message: errorMessage
    });
    this.saveResult.emit({
      success: false,
      status: false,
      message: errorMessage,
      error: error
    });
    
    // Don't close modal on error so user can see the toast and try again
    this.showErrorToast(errorMessage);
  }



  private getCardType(): string {
    return this.entityType() || 'DC';
  }

  /**
   * Force refresh image preview with cache-busting
   * Useful when image has been updated but browser might have cached the old version
   */
  refreshImagePreview(fieldKey: string): void {
    const previewElement = document.getElementById(`${fieldKey}Preview`) as HTMLImageElement;
    if (previewElement) {
      const entityId = this.entityId() || this.formData?._id;
      if (entityId && this.formData?.[fieldKey]) {
        const timestamp = new Date().getTime();
        const newImageUrl = `${this.API_URL}/base/get/image/preview/${this.config.entityType}/${fieldKey}/${entityId}?t=${timestamp}`;
        previewElement.src = newImageUrl;
      }
    }
  }



  /**
   * Force a complete reset of the form (like role-management pattern)
   * Creates completely new formData object to break all references
   */
  forceCompleteReset(): void {
    this.showToast = false;
    this.isSaving = false;
    this.isLoading = false;
    
    // Create completely new formData object (breaks all references)
    const oldFormData = this.formData;
    this.formData = this.createFreshFormDataObject();
        
    // Clear DOM elements asynchronously
    setTimeout(() => {
      // Clear file inputs
      const fileInputs = document.querySelectorAll('input[type="file"]');
      fileInputs.forEach((input) => {
        (input as HTMLInputElement).value = '';
      });
      
      // Clear image previews
      this.config.fields.forEach(field => {
        if (field.type === 'image') {
          const previewElement = document.getElementById(`${field.key}Preview`) as HTMLImageElement;
          if (previewElement) {
            previewElement.src = '';
            previewElement.style.display = 'none';
          }
        }
      });
    }, 0);
    
  }

  /**
   * Create a fresh formData object with proper defaults (role-management pattern)
   */
  private createFreshFormDataObject(): any {
    const freshData: any = {};
    
    // Initialize with proper defaults based on field configuration
    this.config.fields.forEach(field => {
      if (field.type === 'select') {
        if (field.key === 'status') {
          freshData[field.key] = true; // Status defaults to active
        } else if (field.options && field.options.length > 0) {
          freshData[field.key] = field.options[0].id;
        } else {
          freshData[field.key] = '';
        }
      } else {
        freshData[field.key] = ''; // Empty string for other fields
      }
    });
    
    return freshData;
  }

  cancel(): void {
    this.forceCompleteReset();
    // TODO: The 'emit' function requires a mandatory void argument
    this.onCancel.emit();
  }

  resetFormData(): void {
    
    // Create completely new formData object to break all references
    this.formData = {};
    this.showToast = false;
    this.isSaving = false;
    this.isLoading = false;
    
    // DO NOT modify entityId and entityData as they are @Input() properties
    // The parent component controls these values
    
    // Clear any file inputs that might be present
    const fileInputs = document.querySelectorAll('input[type="file"]');
    fileInputs.forEach((input) => {
      (input as HTMLInputElement).value = '';
    });
    
    // Clear any image previews and reset preview elements
    this.config.fields.forEach(field => {
      if (field.type === 'image') {
        const previewId = `${field.key}Preview`;
        const imgElement = document.getElementById(previewId) as HTMLImageElement;
        if (imgElement) {
          imgElement.src = '';
          imgElement.style.display = 'none';
        }
      }
    });
    
    // Initialize completely clean entity with proper defaults
    this.initializeEmptyEntity();
  }

  getImageUrl(fieldKey: string): string {
    // Priority 1: Check if we have a preview URL from new file selection (highest priority)
    const previewElement = document.getElementById(`${fieldKey}Preview`) as HTMLImageElement;
    if (previewElement && previewElement.src && previewElement.src.startsWith('data:')) {
      return previewElement.src;
    }
    
    // Priority 2: Check if we have existing image with entity ID (for initial load)
    const entityId = this.entityId() || this.formData?._id;
    if (entityId && this.formData?.[fieldKey] && !this.formData?.[`${fieldKey}_hasFile`]) {
      // Add cache-busting timestamp to prevent browser caching issues
      const timestamp = new Date().getTime();
      const imageUrl = `${this.API_URL}/base/get/image/preview/${this.config.entityType}/${fieldKey}/${entityId}?t=${timestamp}`;
      return imageUrl;
    }
    
    // Priority 3: If we have a new file but preview not ready, return empty for now
    if (this.formData?.[`${fieldKey}_hasFile`]) {
      return '';
    }
    
    return '';
  }

  hasImagePreview(fieldKey: string): boolean {
    // Priority 1: Check if we have a new file selected (highest priority)
    const hasNewFile = !!this.formData?.[`${fieldKey}File`] || !!this.formData?.[`${fieldKey}_hasFile`];
    if (hasNewFile) {
      return true;
    }
    
    // Priority 2: Check if preview element has a data URL (from new file selection)
    const previewElement = document.getElementById(`${fieldKey}Preview`) as HTMLImageElement;
    if (previewElement && previewElement.src && previewElement.src.startsWith('data:')) {
      return true;
    }
    
    // Priority 3: Check if we have existing image data (lowest priority)
    const entityId = this.entityId() || this.formData?._id;
    const hasExistingImage = !!this.formData?.[fieldKey] && !!entityId;
    if (hasExistingImage) {
      return true;
    }
    
    return false;
  }

  triggerFileInput(fieldKey: string): void {
    if (this.isEdit() === 'false') {
      return;
    }
    
    const fileInput = document.getElementById(`${fieldKey}FileInput`) as HTMLInputElement;
    if (fileInput) {
      fileInput.click();
    } else {
      console.error(`File input element not found for ID: ${fieldKey}FileInput`);
    }
  }

  getFieldValue(field: EditFieldConfig): any {
    return this.formData[field.key];
  }

  setFieldValue(field: EditFieldConfig, value: any): void {
    this.formData[field.key] = value;
  }


  // Toast methods
  showSuccessToast(message: string) {
    this.showToast = false; // Reset first
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'success';
      this.showToast = true;
    }, 100);
  }

  showErrorToast(message: string) {
    this.showToast = false; // Reset first
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = 'error';
      this.showToast = true;
    }, 100);
  }

  onToastClosed() {
    this.showToast = false;
  }
}


