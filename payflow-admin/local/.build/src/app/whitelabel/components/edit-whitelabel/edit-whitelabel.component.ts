import { ChangeDetectorRef, Component, inject, OnInit, input, output } from "@angular/core";

import { FormsModule } from "@angular/forms";

import { VmsInputComponent } from "../../../shared/components/forms-components/vms-input/vms-input.component";
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { BackendService } from "../../../shared/services/backend.service";
import { VmsFileUploadComponent } from '../../../shared/components/forms-components/vms-file-upload/vms-file-upload.component';
import { VmsSpinnerComponent } from "../../../shared/components/ui-components/vms-spinner/vms-spinner.component";
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';


type ComponentMode = "create" | "view" | "edit";

@Component({
  selector: "app-edit-whitelabel",
  imports: [
    FormsModule,
    VmsInputComponent,
    VmsButtonComponent,
    VmsFileUploadComponent,
    VmsSpinnerComponent,
    VmsToastComponent
],
  templateUrl: "./edit-whitelabel.component.html",
  styleUrl: "./edit-whitelabel.component.scss",
})
export class EditWhitelabelComponent implements OnInit {
  readonly mode = input<ComponentMode>("create");
  readonly whitelabelId = input<string | null>();
  readonly rowData = input<any>();
  readonly modalClose = output<any>();

  activeTabIndex = 0;

  whitelabel: any;
  isViewMode = false;
  isLoading = false;

  // Form fields
  url = "";
  app_name = "";
  merchanturl = "";
  desc = "";
  logo = "";

  logoFile: File | null = null;
  logoPreview: string | null = null;
  hasFileValidationError = false; // Track if uploaded file has validation errors

  // Toast properties
  showToast = false;
  toastMessage = "";
  toastType: "success" | "error" | "warning" | "info" = "success";

  private readonly backendService = inject(BackendService);
  cdr = inject(ChangeDetectorRef);

  // Toast methods following KYC configuration pattern
  private showToast_internal(message: string, type: "success" | "error" | "warning" | "info"): void {
    this.showToast = false; // Reset first

    // Use setTimeout to ensure proper rendering
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.markForCheck();
      this.cdr.detectChanges();
    }, 10);
  }

  private showSuccessToast(message: string): void {
    this.showToast_internal(message, "success");
  }

  private showErrorToast(message: string): void {
    this.showToast_internal(message, "error");
  }

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  ngOnInit(): void {
    // Set view mode based on mode input
    this.isViewMode = this.mode() === 'view';

    // Load whitelabel data if we have an ID (edit or view mode)
    if (this.whitelabelId()) {
      this.loadWhitelabel();
    }
  }

  onCancel(): void {
    this.modalClose.emit(null);
  }

  onSubmit(): void {
    const mode = this.mode();
    if (mode === 'create') {
      this.createWhitelabel();
    } else if (mode === 'edit') {
      this.updateWhitelabel();
    }
  }

  onLogoChange(uploadedFiles: any): void {
    if (uploadedFiles && Array.isArray(uploadedFiles) && uploadedFiles.length > 0) {
      const uploadedFile = uploadedFiles[0];
      this.logoFile = uploadedFile.file;

      if (this.logoFile && this.logoFile instanceof File) {
        // Reset error flag before validation
        this.hasFileValidationError = false;
        // Perform comprehensive validation
        this.validateAndProcessFile();
      }
    } else {
      // No file selected - clear error flag
      this.hasFileValidationError = false;
    }
  }

  private createWhitelabel(): void {
    if (this.isFormValid()) {
      const formData = this.buildFormData(false);
      this.submitWhitelabel(
        this.backendService.createWhitelabel(formData),
        'create',
        'created'
      );
    }
  }

  private updateWhitelabel(): void {
    if (this.isFormValid() && this.whitelabelId()) {
      const formData = this.buildFormData(true);
      this.submitWhitelabel(
        this.backendService.updateWhitelabel(formData),
        'update',
        'updated'
      );
    }
  }

  private buildFormData(includeId: boolean): FormData {
    const formData = new FormData();

    const whitelabelId = this.whitelabelId();
    if (includeId && whitelabelId) {
      formData.append('_id', whitelabelId);
    }

    formData.append('app_name', this.app_name);
    formData.append('url', this.url);
    formData.append('merchanturl', this.merchanturl);
    formData.append('desc', this.desc);

    if (this.logoFile) {
      formData.append('banner', this.logoFile);
    }

    return formData;
  }

  private submitWhitelabel(observable: any, action: string, actionPastTense: string): void {
    this.isLoading = true;

    observable.subscribe({
      next: (res: any) => {
        this.isLoading = false;
        if (res.status === false) {
          this.showErrorToast(res.message || `Failed to ${action} whitelabel. Please try again.`);
        } else {
          // Close modal immediately and let parent show success toast
          this.modalClose.emit({
            status: true,
            message: res.message || `Whitelabel ${actionPastTense} successfully!`
          });
        }
      },
      error: (err: any) => {
        console.error(`Error ${action}ing whitelabel:`, err);
        this.showErrorToast(`Failed to ${action} whitelabel. Please try again.`);
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      complete: () => {
        this.isLoading = false;
        this.cdr.detectChanges();
      }
    });
  }

  private clearLogoFile(errorMessage: string): void {
    this.showErrorToast(errorMessage);
    this.logoFile = null;
    this.logoPreview = null;
    this.hasFileValidationError = true; // Mark that there's a validation error
    this.cdr.detectChanges();
  }

  /**
   * Comprehensive file validation with security measures
   * Prevents: Double extension uploads, malicious file types, MIME spoofing
   */
  private validateAndProcessFile(): void {
    if (!this.logoFile) return;

    // Step 1: Validate file size
    const maxSize = 2097152; // 2MB in bytes
    if (this.logoFile.size > maxSize) {
      this.clearLogoFile('File size must be less than 2MB');
      return;
    }

    // Step 2: Sanitize and validate file name (prevent double extensions)
    const sanitizedFileName = this.sanitizeFileName(this.logoFile.name);
    if (!sanitizedFileName) {
      this.clearLogoFile('Invalid file name detected. Please rename the file and try again.');
      return;
    }

    // Step 3: Validate file extension from sanitized name
    const fileExtension = this.getFileExtension(sanitizedFileName);
    const allowedExtensions = ['jpg', 'jpeg', 'png', 'gif'];
    if (!allowedExtensions.includes(fileExtension)) {
      this.clearLogoFile('Only JPG, JPEG, PNG, and GIF files are allowed');
      return;
    }

    // Step 4: Validate MIME type
    const allowedMimeTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif'];
    if (!allowedMimeTypes.includes(this.logoFile.type)) {
      this.clearLogoFile('Invalid file type. Only image files (JPEG , JPG, PNG, GIF) are allowed');
      return;
    }

    // Step 5: Validate file signature (magic bytes) - most critical step
    this.validateFileSignature(this.logoFile)
      .then((isValid) => {
        if (!isValid) {
          this.clearLogoFile('File signature validation failed. The file may be corrupted or not a valid image.');
          return;
        }
        // Step 6: All validations passed - clear error flag and generate preview
        this.hasFileValidationError = false;
        this.generateLogoPreview();
      })
      .catch((error) => {
        console.error('File validation error:', error);
        this.clearLogoFile('Failed to validate file. Please try again with a valid image file.');
      });
  }

  /**
   * Sanitize file name to prevent double extension attacks
   * Removes suspicious patterns and multiple extensions
   */
  private sanitizeFileName(fileName: string): string | null {
    if (!fileName || fileName.trim() === '') {
      return null;
    }

    // Convert to lowercase for consistent checking
    const lowerFileName = fileName.toLowerCase().trim();

    // Check for suspicious patterns
    const suspiciousPatterns = [
      /\.\./,           // Parent directory traversal
      /[<>:"|?*]/,      // Invalid filename characters
      /\.exe$/i,        // Executable files
      /\.bat$/i,        // Batch files
      /\.cmd$/i,        // Command files
      /\.sh$/i,         // Shell scripts
      /\.php$/i,        // PHP files
      /\.asp$/i,        // ASP files
      /\.jsp$/i,        // JSP files
      /\.js$/i,         // JavaScript files
      /\.html$/i,       // HTML files
      /\.htm$/i,        // HTM files
      /\.svg$/i,        // SVG files (can contain scripts)
      /\.xml$/i,        // XML files
    ];

    for (const pattern of suspiciousPatterns) {
      if (pattern.test(lowerFileName)) {
        return null;
      }
    }

    // Check for double extensions (e.g., file.html.png, file.php.jpg)
    const parts = lowerFileName.split('.');
    if (parts.length > 2) {
      // More than one dot - potential double extension
      // Check if any middle part is a suspicious extension
      const dangerousExtensions = [
        'exe', 'bat', 'cmd', 'sh', 'php', 'asp', 'aspx', 'jsp', 
        'js', 'html', 'htm', 'svg', 'xml', 'cgi', 'pl', 'py'
      ];
      
      for (let i = 1; i < parts.length - 1; i++) {
        if (dangerousExtensions.includes(parts[i])) {
          return null; // Detected dangerous double extension
        }
      }
    }

    // Remove any null bytes (can be used to bypass validation)
    const sanitized = fileName.replace(/\0/g, '');

    // Ensure the filename is not too long
    if (sanitized.length > 255) {
      return null;
    }

    return sanitized;
  }

  /**
   * Get file extension from filename
   */
  private getFileExtension(fileName: string): string {
    const parts = fileName.toLowerCase().split('.');
    return parts.length > 1 ? parts[parts.length - 1] : '';
  }

  /**
   * Validate file signature (magic bytes) to ensure file is actually an image
   * This prevents MIME type spoofing and extension manipulation
   */
  private validateFileSignature(file: File): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onloadend = (e: any) => {
        if (!e.target || !e.target.result) {
          resolve(false);
          return;
        }

        const arr = new Uint8Array(e.target.result as ArrayBuffer);
        
        // Check magic bytes for different image formats
        const isValidImage = this.checkImageMagicBytes(arr, file.type);
        resolve(isValidImage);
      };

      reader.onerror = () => {
        reject(new Error('Failed to read file'));
      };

      // Read first 12 bytes (enough for most image format signatures)
      reader.readAsArrayBuffer(file.slice(0, 12));
    });
  }

  /**
   * Check if the file's magic bytes match the declared MIME type
   */
  private checkImageMagicBytes(bytes: Uint8Array, mimeType: string): boolean {
    if (bytes.length < 4) {
      return false;
    }

    // JPEG magic bytes: FF D8 FF
    if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
      return bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
    }

    // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
    if (mimeType === 'image/png') {
      return bytes[0] === 0x89 && 
             bytes[1] === 0x50 && 
             bytes[2] === 0x4E && 
             bytes[3] === 0x47 &&
             bytes[4] === 0x0D && 
             bytes[5] === 0x0A && 
             bytes[6] === 0x1A && 
             bytes[7] === 0x0A;
    }

    // GIF magic bytes: 47 49 46 38 (GIF8)
    if (mimeType === 'image/gif') {
      return bytes[0] === 0x47 && 
             bytes[1] === 0x49 && 
             bytes[2] === 0x46 && 
             bytes[3] === 0x38 &&
             (bytes[4] === 0x37 || bytes[4] === 0x39) && // 7 or 9 (GIF87a or GIF89a)
             bytes[5] === 0x61; // 'a'
    }

    return false;
  }

  private generateLogoPreview(): void {
    if (this.logoFile) {
      const reader = new FileReader();
      reader.onload = (e: any) => {
        this.logoPreview = e.target.result;
        this.cdr.detectChanges();
      };
      reader.readAsDataURL(this.logoFile);
    }
  }

  getLogoUrl(): string {
    const whitelabelId = this.whitelabelId();
    if (whitelabelId) {
      return `${this.backendService.getApiUrl()}/coupon_mgmt/assets/image/whitelabel/${whitelabelId}`;
    }
    return '';
  }

  onImageError(event: any): void {
    event.target.style.display = 'none';
  }

  isFormValid(): boolean {
    // Check if all required fields are filled AND no file validation errors
    const fieldsValid = !!(this.app_name && this.url && this.merchanturl && this.desc);
    return fieldsValid && !this.hasFileValidationError;
  }

  getButtonLabel(): string {
    if (this.isLoading) {
      return this.mode() === 'create' ? 'Creating...' : 'Updating...';
    }
    return this.mode() === 'create' ? 'Create Whitelabel' : 'Update Whitelabel';
  }

  private handleLoadingState(isLoading: boolean): void {
    this.isLoading = isLoading;
    this.cdr.detectChanges();
  }

  private loadWhitelabel(): void {
    const whitelabelId = this.whitelabelId();
    if (!whitelabelId) return;

    this.handleLoadingState(true);

    this.backendService.loadWhitelabel(whitelabelId)
      .subscribe({
        next: (res: any) => {
          if (res && res._id) { // NOSONAR
            this.whitelabel = res;
            this.app_name = res.app_name || "";
            this.url = res.url || "";
            this.merchanturl = res.merchanturl || "";
            this.desc = res.desc || "";
          }
          this.handleLoadingState(false);
        },
        error: (err: any) => {
          console.error("Error loading whitelabel:", err);
          this.showErrorToast('Failed to load whitelabel data. Please try again.');
          this.handleLoadingState(false);
        }
      });
  }

  onValidationError(errorMessage: string): void {
    this.showErrorToast(errorMessage);
  }
}

