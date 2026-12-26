import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';

import { AuthService } from '../../../shared/services/auth.service';
import { ApiService } from '../../../shared/services/api.service';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { environment } from '../../../../environments/environment';

@Component({
  selector: 'app-merchant-change-password',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    VmsButtonComponent,
    VmsInputComponent,
    VmsToastComponent
],
  templateUrl: './merchant-change-password.component.html',
  styleUrl: './merchant-change-password.component.scss'
})

export class MerchantChangePasswordComponent implements OnInit {
  // Constants
  private readonly STORAGE_KEY_USED = 'usedMerchantPasswordLinks';
  private readonly STORAGE_KEY_ACCESSED = 'accessedMerchantPasswordLinks';
  private readonly ERROR_LINK_USED = 'This password change link has already been used. Please request a new password change link.';
  private readonly ERROR_LINK_ACCESSED = 'This password change link has already been accessed. Please request a new password change link.';
  private readonly SUCCESS_MESSAGE = 'Password reset successful!';
  private readonly ERROR_MESSAGE_DEFAULT = 'Password reset failed. Please try again.';
  private readonly ERROR_FETCH_DATA = 'Failed to fetch password data';
  private readonly ERROR_LINK_INVALID = 'This password link is invalid or has expired. Please contact support for a new link.';
  private readonly TOAST_DELAY_MS = 10;

  resetPasswordForm: FormGroup;
  isLoading = false;
  errorMessage = '';
  successMessage = '';
  email = '';
  otp = '';
  request: { id?: string; password?: string; confirmpassword?: string } = {};
  isLinkUsed = false;
  API_URL = environment.apiUrl;
  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' = 'success';

  private readonly fb = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly apiService = inject(ApiService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);

  constructor() {
    this.resetPasswordForm = this.fb.group({ // NOSONAR - Deprecated FormGroup constructor but needed for compatibility
      newPassword: ['', [Validators.required, Validators.minLength(12)]],
      confirmPassword: ['', [Validators.required]]
    }, { validators: this.passwordMatchValidator });
  }

  ngOnInit(): void {
    this.route.params.subscribe(params => {
      this.request.id = params['id'];
      this.validateAndInitializeLink(params['id']);
    });
  }

  /**
   * Validate link and initialize if valid
   */
  private validateAndInitializeLink(linkId: string): void {
    if (this.isLinkInStorage(this.STORAGE_KEY_USED, linkId)) {
      this.markLinkAsUsed(this.ERROR_LINK_USED);
      return;
    }

    if (this.isLinkInStorage(this.STORAGE_KEY_ACCESSED, linkId)) {
      this.markLinkAsUsed(this.ERROR_LINK_ACCESSED);
      return;
    }

    // Mark link as accessed
    this.addToStorage(this.STORAGE_KEY_ACCESSED, linkId);

    // Fetch password data
    if (this.request.id) {
      this.getPasswordData(this.request.id);
    }
  }

  /**
   * Check if link exists in localStorage
   */
  private isLinkInStorage(storageKey: string, linkId: string): boolean {
    const links = this.getFromStorage(storageKey);
    return links.includes(linkId);
  }

  /**
   * Mark link as used and set error message
   */
  private markLinkAsUsed(errorMessage: string): void {
    this.isLinkUsed = true;
    this.errorMessage = errorMessage;
  }

  /**
   * Get array from localStorage
   */
  private getFromStorage(key: string): string[] {
    return JSON.parse(localStorage.getItem(key) || '[]'); // NOSONAR
  }

  /**
   * Add item to localStorage array
   */
  private addToStorage(key: string, value: string): void {
    const items = this.getFromStorage(key);
    items.push(value);
    localStorage.setItem(key, JSON.stringify(items));
  }

    onLogoError(event: any) {
  event.target.src = '/assets/images/vepaylogo.svg';
}

  async getPasswordData(id: string): Promise<void> {
    if (!id) return;

    this.isLoading = true;

    // Server checks the link token is valid, unexpired and unused.
    this.apiService.get(environment.apiUrl + '/auth/update/merchantpassword/verify/' + encodeURIComponent(id)).subscribe({
      next: (response: any) => {
        this.isLoading = false;
        if (!response?.status) {
          this.markLinkAsUsed(this.ERROR_LINK_INVALID);
        }
        this.cdr.detectChanges();
      },
      error: (error: any) => {
        console.error("Error fetching password data:", error);
        this.isLoading = false;
        this.showErrorToast(this.ERROR_FETCH_DATA);
      }
    });
  }

  get newPassword() {
    return this.resetPasswordForm.get('newPassword');
  }

  get confirmPassword() {
    return this.resetPasswordForm.get('confirmPassword');
  }

  passwordMatchValidator(group: FormGroup) {
    const password = group.get('newPassword');
    const confirmPassword = group.get('confirmPassword');

    if (password?.value && confirmPassword?.value && password.value !== confirmPassword.value) {
      confirmPassword.setErrors({ mismatch: true });
    } else if (confirmPassword?.hasError('mismatch')) {
      confirmPassword.setErrors(null);
    }

    return null;
  }

  onSubmit(): void {
    if (this.resetPasswordForm.valid && !this.isLinkUsed) {
      this.isLoading = true;
      this.errorMessage = '';
      this.successMessage = '';
      this.request.password = this.resetPasswordForm.value.newPassword;
      this.request.confirmpassword = this.resetPasswordForm.value.confirmPassword;

      // Make direct API call using ApiService
      this.apiService.post(environment.apiUrl + '/auth/update/merchantpassword', this.request).subscribe({
        next: (response: any) => {
          this.isLoading = false;
          this.handlePasswordResetResponse(response);
        },
        error: (error: { message?: string }) => {
          this.isLoading = false;
          const errorMsg = this.getErrorMessage(error);
          this.showErrorToast(errorMsg);
        }
      });
    } else if (this.isLinkUsed) {
      this.showErrorToast(this.ERROR_LINK_USED);
    } else {
      this.markFormGroupTouched();
    }
  }

  /**
   * Handle password reset response
   */
  private handlePasswordResetResponse(response: any): void {
    if (response.status || response.success) {
      // Mark link as used
      this.addToStorage(this.STORAGE_KEY_USED, this.request.id!);

      const successMsg = response.message || this.SUCCESS_MESSAGE;
      this.successMessage = successMsg;
      this.showSuccessToast(successMsg);
    } else {
      const errorMsg = this.getResponseErrorMessage(response);
      this.errorMessage = errorMsg;
      this.showErrorToast(errorMsg);
    }
  }

  /**
   * Extract error message from response object
   */
  private getResponseErrorMessage(response: any): string {
    return response.msg || response.message || this.ERROR_MESSAGE_DEFAULT;
  }

  /**
   * Extract error message from error object
   */
  private getErrorMessage(error: { message?: string }): string {
    return error.message || this.ERROR_MESSAGE_DEFAULT; // NOSONAR
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.showToastWithType(message, 'success');
  }

  private showErrorToast(message: string): void {
    this.showToastWithType(message, 'error');
  }

  /**
   * Show toast with specified type
   */
  private showToastWithType(message: string, type: 'success' | 'error'): void {
    this.toastMessage = message;
    this.toastType = type;
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
    if (this.toastType === 'success') {
      // Navigate to login after toast is closed for success
      setTimeout(() => {
        this.router.navigate(['/auth/login']);
      }, 300); // Small delay for smooth transition
    }
  }

  onBackToLogin(): void {
    this.router.navigate(['/auth/login']);
  }

  private markFormGroupTouched(): void {
    Object.keys(this.resetPasswordForm.controls).forEach(key => {
      this.resetPasswordForm.get(key)?.markAsTouched();
    });
  }

  getNewPasswordErrorMessage(): string {
    if (this.newPassword?.hasError('required') && this.newPassword?.touched) {
      return 'New password is required';
    }
    if (this.newPassword?.hasError('minlength') && this.newPassword?.touched) {
      return 'Password must be at least 12 characters long';
    }
    return '';
  }

  getConfirmPasswordErrorMessage(): string {
    if (this.confirmPassword?.hasError('required') && this.confirmPassword?.touched) {
      return 'Please confirm your password';
    }
    if (this.confirmPassword?.hasError('mismatch') && this.confirmPassword?.touched) {
      return 'Passwords do not match';
    }
    return '';
  }
}
