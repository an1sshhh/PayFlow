import { Component, inject, OnInit, OnDestroy, ChangeDetectorRef, ViewChild } from '@angular/core';

import { FormsModule } from '@angular/forms';
import { VmsFlexComponent } from '../shared/components/layout-components/vms-flex/vms-flex.component';
import { VmsButtonComponent } from '../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../shared/components/forms-components/vms-input/vms-input.component';
import { environment } from '../../environments/environment';
import { ApiService } from '../shared/services/api.service';
import { ApiResponse } from '../shared/models/common.model';
import { VmsCardComponent } from '../shared/components/layout-components/vms-card/vms-card.component';
import { VmsFileUploadComponent, UploadedFile } from '../shared/components/forms-components/vms-file-upload/vms-file-upload.component';
import { VmsToastComponent } from '../shared/components/notification-components/vms-toast/vms-toast.component';
import { Subject, takeUntil } from 'rxjs';
import { SimpleAccessService } from '../shared/services/simpleaccess.service';

@Component({
  selector: 'app-panel-config',
  standalone: true,
  imports: [
    FormsModule,
    VmsFlexComponent,
    VmsButtonComponent,
    VmsInputComponent,
    VmsCardComponent,
    VmsFileUploadComponent,
    VmsToastComponent
],
  templateUrl: './panel-config.component.html',
  styleUrls: ['./panel-config.component.scss']
})
export class PanelConfigComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('logoUpload') logoUpload?: VmsFileUploadComponent;
  @ViewChild('faviconUpload') faviconUpload?: VmsFileUploadComponent;

  API_URL = environment.apiUrl;

  applicationName = '';
  description = '';
  logoFile: File | null = null;
  faviconFile: File | null = null;
  logoPreviewUrl: string | null = null;
  faviconPreviewUrl: string | null = null;
  justifyContent: 'start' | 'center' | 'end' | 'between' | 'around' = 'between';
  gapSize: "20px" | "15px" | "10px" | "5px" = '10px';
  isLoading = false;
  editAccess = true;

  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  private readonly apiService = inject(ApiService);
  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editRoleAccess: boolean = false;

  ngOnInit(): void {
    this.loadConfiguration();
    this.simpleAccessService.getData("Configurations", "Panel Configuration").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editRoleAccess = true;
      }
      this.cdr.detectChanges();
    });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    
    // Clean up preview URLs to prevent memory leaks
    if (this.logoPreviewUrl) {
      URL.revokeObjectURL(this.logoPreviewUrl);
    }
    if (this.faviconPreviewUrl) {
      URL.revokeObjectURL(this.faviconPreviewUrl);
    }
  }


  onLogoFilesChange(event: UploadedFile[]): void {
    // Clean up previous preview URL
    if (this.logoPreviewUrl) {
      URL.revokeObjectURL(this.logoPreviewUrl);
      this.logoPreviewUrl = null;
    }

    if (event.length > 0) {
      const uploadedFile = event[0];
      if (this.validateFileType(uploadedFile.file)) {
        this.logoFile = uploadedFile.file;
        // Create preview URL
        this.logoPreviewUrl = URL.createObjectURL(uploadedFile.file);
      } else {
        this.showErrorToast('Please select a valid image file (JPG, JPEG, PNG)');
        this.logoFile = null;
        this.logoUpload?.removeFile(uploadedFile);
      }
    } else {
      this.logoFile = null;
    }
    this.cdr.detectChanges();
  }

  onFaviconFilesChange(event: UploadedFile[]): void {
    // Clean up previous preview URL
    if (this.faviconPreviewUrl) {
      URL.revokeObjectURL(this.faviconPreviewUrl);
      this.faviconPreviewUrl = null;
    }

    if (event.length > 0) {
      const uploadedFile = event[0];
      if (this.validateFileType(uploadedFile.file)) {
        this.faviconFile = uploadedFile.file;
        // Create preview URL
        this.faviconPreviewUrl = URL.createObjectURL(uploadedFile.file);
      } else {
        this.showErrorToast('Please select a valid image file (JPG, JPEG, PNG)');
        this.faviconFile = null;
        this.faviconUpload?.removeFile(uploadedFile);
      }
    } else {
      this.faviconFile = null;
    }
    this.cdr.detectChanges();
  }

  /** Load existing config */
  loadConfiguration(): void {
    this.apiService.get<any>('/base/site/config/info').subscribe({
      next: (res: ApiResponse<any>) => {
        // Check different possible response structures
        if (res.success && res.data) { // NOSONAR
          this.applicationName = res.data.name || res.data.applicationName || '';
          this.description = res.data.desc || res.data.description || '';
        } else if (res.data) { // NOSONAR
          // Handle case where success field might not exist        
          this.applicationName = res.data.name || res.data.applicationName || ''; // NOSONAR
          this.description = res.data.desc || res.data.description || ''; // NOSONAR
        } else if (res) { // NOSONAR
          this.applicationName = (res as any).name || (res as any).applicationName || ''; // NOSONAR
          this.description = (res as any).desc || (res as any).description || ''; // NOSONAR
        }
      },
      error: (err) => {
        console.error('Failed to load config', err);
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  /** Save configuration with FormData */
  onSave(): void {
    if (!this.applicationName.trim()) {
      this.showErrorToast('Application Name is required');
      return;
    }

    if (!this.description.trim()) {
      this.showErrorToast('Description is required');
      return;
    }

    // Debug: Check values before creating FormData


    // Create FormData and append all data
    const formData = new FormData();
    formData.append('name', this.applicationName.trim());
    formData.append('desc', this.description.trim());

    // Append logo file if selected
    if (this.logoFile) {
      formData.append('logo', this.logoFile);

    }

    // Fix: Use 'fevicon' to match backend expectations
    if (this.faviconFile) {
      formData.append('fevicon', this.faviconFile);

    }





    this.isLoading = true;

    // Send FormData directly
    this.apiService.post<any>('/base/site/config', formData).subscribe({
      next: (res: any) => {

        if (res.status === true) {
          this.showSuccessToast('Configuration saved successfully');
          
          // Clean up blob URLs to prevent memory leaks
          if (this.logoPreviewUrl) {
            URL.revokeObjectURL(this.logoPreviewUrl);
          }
          if (this.faviconPreviewUrl) {
            URL.revokeObjectURL(this.faviconPreviewUrl);
          }
          
          // Reload page after short delay to show success toast and display updated logo/favicon
          setTimeout(() => {
            window.location.reload();
          }, 500);
        }
      },
      error: (err) => {
        console.error('Save error:', err);
        this.showErrorToast('Failed to save configuration');
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
      }
    });
  }

  /** Handle keyboard events on Save button */
  onSaveKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!this.isLoading && this.editAccess) {
        this.onSave();
      }
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      (event.target as HTMLElement).blur();
    }
  }

  /** Input change handlers */
  onApplicationNameChange(value: string | number): void {
    this.applicationName = String(value);
  }

  onDescriptionChange(value: string | number): void {
    this.description = String(value);
  }

  /** Logo file input */
  handleLogoFileInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files.length > 0) { // NOSONAR
      const file = input.files[0];

      // Validate file type
      if (this.validateFileType(file)) {
        this.logoFile = file;

      } else {
        this.showErrorToast('Please select a valid image file (JPG, JPEG, PNG)');
        input.value = ''; // Clear the input
      }
    }
  }

  /** Favicon file input */
  handleFaviconFileInput(event: Event): void {
    const input = event.target as HTMLInputElement; 
    if (input.files && input.files.length > 0) { // NOSONAR
      const file = input.files[0];

      // Validate file type
      if (this.validateFileType(file)) {
        this.faviconFile = file;

      } else {
        this.showErrorToast('Please select a valid image file (JPG, JPEG, PNG)');
        input.value = ''; // Clear the input
      }
    }
  }

  /** Validate file type */
  private validateFileType(file: File): boolean {
    const validTypes = ['image/jpeg', 'image/jpg', 'image/png'];
    const validExtensions = ['jpg', 'jpeg', 'png'];

    const fileExtension = file.name.split('.').pop()?.toLowerCase();

    return validTypes.includes(file.type) &&
      validExtensions.includes(fileExtension ?? '');
  }

  // Local toast methods
  private showSuccessToast(message: string): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "success";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showErrorToast(message: string): void {
    this.showToast = false; // Reset first

    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = "error";
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }


}

