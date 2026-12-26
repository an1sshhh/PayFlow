import { Component, ChangeDetectorRef, inject } from '@angular/core';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';

import { AuthService } from '../../../shared/services/auth.service';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { environment } from '../../../../environments/environment';
import { AuthShowcaseComponent } from '../shared/auth-showcase.component';
import * as  data from   "../../../../version.json";

@Component({
  selector: 'app-forgot-password',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    VmsToastComponent,
    AuthShowcaseComponent
],
  templateUrl: './forgot-password.component.html',
  styleUrls: ['../shared/auth-shell.scss']
})
export class ForgotPasswordComponent {
  // Constants
  private readonly ERROR_MESSAGE_DEFAULT = 'Failed to send reset instructions. Please try again.';

  forgotPasswordForm: FormGroup;
  isLoading = false;
  errorMessage = '';
  successMessage = '';
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' = 'success';
  API_URL = environment.apiUrl;
  version = (data as any).version;
  private readonly fb = inject(FormBuilder);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);

  constructor() {
    this.forgotPasswordForm = this.fb.group({
      email: ['', [Validators.required, Validators.email]]
    });
  }

  get email() {
    return this.forgotPasswordForm.get('email');
  }

    onLogoError(event: any) {
  event.target.src = '/assets/images/vepaylogo.svg';
}

  onSubmit(): void {
    if (this.forgotPasswordForm.valid) {
      this.isLoading = true;
      this.clearMessages();

      this.authService.forgotPassword(this.forgotPasswordForm.value).subscribe({
        next: (response) => {
          this.isLoading = false;
          this.handleSuccessResponse(response.message);
        },
        error: (error) => {
          this.isLoading = false;
          this.handleErrorResponse(error.message);
        }
      });
    } else {
      this.markFormGroupTouched();
    }
  }

  /**
   * Clear error and success messages
   */
  private clearMessages(): void {
    this.errorMessage = '';
    this.successMessage = '';
    this.cdr.detectChanges();
  }

  /**
   * Handle successful forgot password response
   */
  private handleSuccessResponse(message: string): void {
    this.successMessage = message;
    this.showSuccessToast(message);
    this.cdr.detectChanges();
  }

  /**
   * Handle error response
   */
  private handleErrorResponse(message?: string): void {
    const errorMsg = message || this.ERROR_MESSAGE_DEFAULT; // NOSONAR
    this.errorMessage = errorMsg;
    this.showErrorToast(errorMsg);
    this.cdr.detectChanges();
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
  }

  onBackToLogin(): void {
    this.router.navigate(['/auth/login']);
  }

  private markFormGroupTouched(): void {
    Object.keys(this.forgotPasswordForm.controls).forEach(key => {
      this.forgotPasswordForm.get(key)?.markAsTouched();
    });
  }

  getEmailErrorMessage(): string {
    if (this.email?.hasError('required') && this.email?.touched) {
      return 'Email is required';
    }
    if (this.email?.hasError('email') && this.email?.touched) {
      return 'Please enter a valid email address';
    }
    return '';
  }
}