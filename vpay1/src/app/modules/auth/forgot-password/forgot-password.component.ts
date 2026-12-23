import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { RouterLink } from '@angular/router';

import { environment } from '../../../../environments/environment';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfIconComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
} from '../../../shared/components';
import { apiErrorMessage, isApiPending } from '../../../shared/utils/api-pending.util';
import { revealErrors } from '../../../shared/utils/form.util';
import { AuthLayoutComponent } from '../auth-layout/auth-layout.component';
import { AuthFlowService } from '../services/auth-flow.service';

/** /auth/forgot-password: emails a one-time reset link. */
@Component({
  selector: 'app-forgot-password',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    AuthLayoutComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfIconComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './forgot-password.component.html',
  styleUrls: ['../shared/auth-form.scss', './forgot-password.component.scss'],
})
export class ForgotPasswordComponent {
  private readonly fb = inject(FormBuilder);
  private readonly authFlow = inject(AuthFlowService);

  protected readonly appVersion = environment.appVersion;
  protected readonly submitting = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly successMessage = signal('');

  protected readonly emailMessages = {
    required: 'Email is required',
    email: 'Please enter a valid email address',
    maxlength: 'Please enter a valid email address',
  };

  protected readonly form = this.fb.nonNullable.group({
    email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
  });

  protected submit(): void {
    if (this.submitting()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.submitting.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    this.authFlow.forgotPassword(this.form.getRawValue().email.trim()).subscribe({
      next: (result) => {
        this.submitting.set(false);
        this.successMessage.set(result.message);
      },
      error: (error: unknown) => {
        this.submitting.set(false);
        if (isApiPending(error)) {
          this.apiPending.set(true);
          return;
        }
        const message = apiErrorMessage(
          error,
          'Failed to send reset instructions. Please try again.',
        );
        this.errorMessage.set(message);
      },
    });
  }
}
