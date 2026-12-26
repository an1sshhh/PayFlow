import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule, AbstractControl, ValidationErrors } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';

import { AuthService } from '../../../shared/services/auth.service';
import { ApiService } from '../../../shared/services/api.service';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { PasswordStrengthComponent } from '../../../profile/password-strength/password-strength.component';
import { AuthShowcaseComponent } from '../shared/auth-showcase.component';
import { environment } from '../../../../environments/environment';
import *as data from "../../../../version.json";
interface ResetPasswordResponse {
  status?: boolean;
  success?: boolean;
  message?: string;
  msg?: string;
}

@Component({
  selector: 'app-reset-password',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    VmsInputComponent,
    VmsToastComponent,
    PasswordStrengthComponent,
    AuthShowcaseComponent
],
  templateUrl: './reset-password.component.html',
  styleUrls: ['../shared/auth-shell.scss', './reset-password.component.scss']
})
export class ResetPasswordComponent implements OnInit {
  resetPasswordForm: FormGroup;
  isLoading = false;
  errorMessage = '';
  successMessage = '';
  email = '';
  otp = '';
  request: { id?: string; password?: string; confirmpassword?: string } = {};
  isLinkUsed = false;
  API_URL = environment.apiUrl;
  isPasswordStrong = false;
  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' = 'success';
  version = (data as any).version;

  // Constants
  private readonly USED_LINKS_KEY = 'usedResetLinks';
  private readonly ACCESSED_LINKS_KEY = 'accessedResetLinks';
  private readonly DEFAULT_ERROR_MESSAGE = 'Password reset failed. Please try again.';
  private readonly DEFAULT_SUCCESS_MESSAGE = 'Password reset successful!';
  private readonly LINK_ALREADY_USED_MESSAGE = 'This reset link has already been used. Please request a new password reset.';
  private readonly LINK_ALREADY_ACCESSED_MESSAGE = 'This reset link has already been accessed. Please request a new password reset.';

  private readonly fb = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly apiService = inject(ApiService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly cdr = inject(ChangeDetectorRef);

  constructor() {
    this.resetPasswordForm = this.fb.group({ // NOSONAR - Deprecated FormGroup constructor but needed for compatibility
      newPassword: ['', [Validators.required, Validators.minLength(12), this.passwordValidator]],
      confirmPassword: ['', [Validators.required]]
    }, { validators: this.passwordMatchValidator });
  }

  ngOnInit(): void {
    this.route.params.subscribe(params => {
      this.request.id = params['id'];
      this.checkAndHandleLinkStatus(params['id']);
    });
  }

  private checkAndHandleLinkStatus(linkId: string): void {
    const linkChecks = [
      { storageKey: this.USED_LINKS_KEY, message: this.LINK_ALREADY_USED_MESSAGE },
      { storageKey: this.ACCESSED_LINKS_KEY, message: this.LINK_ALREADY_ACCESSED_MESSAGE }
    ];

    for (const check of linkChecks) {
      if (this.isLinkInStorage(check.storageKey, linkId)) {
        this.isLinkUsed = true;
        this.errorMessage = check.message;
        return;
      }
    }

    this.addLinkToStorage(this.ACCESSED_LINKS_KEY, linkId);
  }

  private getStorageArray(key: string): string[] {
    return JSON.parse(localStorage.getItem(key) || '[]'); // NOSONAR - OR operator needed for localStorage null handling
  }

  private isLinkInStorage(storageKey: string, linkId: string): boolean {
    const links = this.getStorageArray(storageKey);
    return links.includes(linkId);
  }

  private addLinkToStorage(storageKey: string, linkId: string): void {
    const links = this.getStorageArray(storageKey);
    links.push(linkId);
    localStorage.setItem(storageKey, JSON.stringify(links));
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

  onLogoError(event: any) {
    event.target.src = '/assets/images/vepaylogo.svg';
  }

  onSubmit(): void {
    if (this.resetPasswordForm.valid && !this.isLinkUsed) {

      // Check if password is strong enough
      if (!this.isPasswordStrong) {
        this.showErrorToast('Please enter a stronger password that meets all requirements.');
        return;
      }

      this.isLoading = true;
      this.errorMessage = '';
      this.successMessage = '';
      this.request.password = this.resetPasswordForm.value.newPassword;
      this.request.confirmpassword = this.resetPasswordForm.value.confirmPassword;

      // Make direct API call using ApiService
      this.apiService.post(environment.apiUrl + '/auth/update/forgotpassword', this.request).subscribe({
        next: (response: ResetPasswordResponse) => {
          this.isLoading = false;
          this.handleResetPasswordResponse(response);
        },
        error: (error: { message?: string }) => {
          this.isLoading = false;
          this.showErrorToast(this.getMessage(error.message, this.DEFAULT_ERROR_MESSAGE));
        }
      });
    } else if (this.isLinkUsed) {
      this.showErrorToast('This reset link has already been used.');
    } else {
      this.markFormGroupTouched();
    }
  }

  private handleResetPasswordResponse(response: ResetPasswordResponse): void {
    // Access the actual data from ApiResponse wrapper
    if (response.status || response.success) { // NOSONAR - OR operator needed to check multiple response flags
      this.markLinkAsUsed();
      const message = this.getMessage(response.message, this.DEFAULT_SUCCESS_MESSAGE);
      this.successMessage = message;
      this.showSuccessToast(message);
      this.authService.logout('Your password has been changed successfully. Please login with your new password.');
    } else {
      const errorMsg = this.getResponseErrorMessage(response);
      this.errorMessage = errorMsg;
      this.showErrorToast(errorMsg);
    }
  }

  private markLinkAsUsed(): void {
    if (this.request.id) {
      this.addLinkToStorage(this.USED_LINKS_KEY, this.request.id);
    }
  }

  private getResponseErrorMessage(response: ResetPasswordResponse): string {
    return response.msg || response.message || this.DEFAULT_ERROR_MESSAGE; // NOSONAR - OR operator needed for multiple fallback checks
  }

  private getMessage(message: string | undefined, defaultMessage: string): string {
    return message || defaultMessage; // NOSONAR - OR operator needed for fallback message
  }

  private showSuccessToast(message: string): void {
    this.displayToast(message, 'success');
  }

  private showErrorToast(message: string): void {
    this.displayToast(message, 'error');
  }

  private displayToast(message: string, type: 'success' | 'error'): void {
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

  onRequestNewResetLink(): void {
    this.router.navigate(['/auth/forgot-password']);
  }

  private markFormGroupTouched(): void {
    Object.keys(this.resetPasswordForm.controls).forEach(key => {
      this.resetPasswordForm.get(key)?.markAsTouched();
    });
  }

  private getFieldErrorMessage(field: AbstractControl | null, errorMessages: Record<string, string>): string {
    if (!field?.touched) return '';

    for (const [errorType, message] of Object.entries(errorMessages)) {
      if (field.hasError(errorType)) {
        return message;
      }
    }
    return '';
  }

  getNewPasswordErrorMessage(): string {
    return this.getFieldErrorMessage(this.newPassword, {
      'required': 'New password is required',
      'minlength': 'Password must be at least 12 characters long',
      'invalidPassword': 'Password must contain at least one uppercase letter, one lowercase letter, one number, one special character, and be between 12-16 characters long'
    });
  }

  getConfirmPasswordErrorMessage(): string {
    return this.getFieldErrorMessage(this.confirmPassword, {
      'required': 'Please confirm your password',
      'mismatch': 'Passwords do not match'
    });
  }

  passwordValidator(control: AbstractControl): ValidationErrors | null {
    const passwordRegex =
      /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#])[A-Za-z\d@$!%*?&#]{12,16}$/;

    if (!control.value) return null;
    return passwordRegex.test(control.value) ? null : { invalidPassword: true };
  }

  passwordValid(isValid: boolean): void {
    this.isPasswordStrong = isValid;
  }
}
