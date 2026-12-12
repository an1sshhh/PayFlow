import { Component, inject, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import { PfButtonComponent } from '../../../shared/components/forms-components/pf-button/pf-button.component';
import { PfInputComponent } from '../../../shared/components/forms-components/pf-input/pf-input.component';
import { PfNotificationBannerComponent } from '../../../shared/components/notification-components/pf-notification-banner/pf-notification-banner.component';
import { PASSWORD_HINT, PASSWORD_PATTERN } from '../../../shared/models/auth.model';
import { ApiService } from '../../../shared/services/api.service';
import { AuthService } from '../../../shared/services/auth.service';
import { ToasterService } from '../../../shared/services/toaster.service';
import { applyServerIssues, revealErrors } from '../../../shared/utils/form.util';
import { AuthLayoutComponent } from '../auth-layout/auth-layout.component';

/** Group validator: confirmPassword must equal password (error `mismatch` on confirmPassword). */
function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password = group.get('password')?.value as string | undefined;
  const confirm = group.get('confirmPassword');
  if (!confirm) {
    return null;
  }
  if (confirm.value && password !== confirm.value) {
    if (!confirm.hasError('mismatch')) {
      confirm.setErrors({ ...(confirm.errors ?? {}), mismatch: true });
    }
  } else if (confirm.hasError('mismatch')) {
    const { mismatch: _removed, ...rest } = confirm.errors ?? {};
    confirm.setErrors(Object.keys(rest).length > 0 ? rest : null);
  }
  return null;
}

/**
 * Merchant self-registration: creates the merchant, its default settings and the first user
 * (role owner) in one call (`POST /core/auth/register`) and signs that user in.
 */
@Component({
  selector: 'app-register',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterLink,
    AuthLayoutComponent,
    PfButtonComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './register.component.html',
  styleUrls: ['./register.component.scss'],
})
export class RegisterComponent {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  protected readonly passwordHint = PASSWORD_HINT;
  protected readonly submitting = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly form = this.fb.nonNullable.group(
    {
      merchantName: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(120)]],
      name: ['', [Validators.required, Validators.maxLength(120)]],
      email: ['', [Validators.required, Validators.email, Validators.maxLength(254)]],
      password: ['', [Validators.required, Validators.pattern(PASSWORD_PATTERN)]],
      confirmPassword: ['', [Validators.required]],
    },
    { validators: passwordsMatch },
  );

  protected submit(): void {
    this.errorMessage.set('');
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const { merchantName, name, email, password } = this.form.getRawValue();
    this.submitting.set(true);
    this.auth
      .register({
        merchantName: merchantName.trim(),
        name: name.trim(),
        email: email.trim(),
        password,
      })
      .subscribe({
        next: (session) => {
          this.submitting.set(false);
          this.toaster.success(
            `Welcome to PayFlow. ${session.merchant?.name ?? 'Your merchant'} is ready.`,
          );
          void this.router.navigateByUrl('/dashboard');
        },
        error: (error: unknown) => {
          this.submitting.set(false);
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(this.form, apiError.issues);
          if (apiError.code === 'EMAIL_ALREADY_EXISTS') {
            this.form.controls.email.setErrors({ server: apiError.message });
            this.form.controls.email.markAsTouched();
          } else if (!apiError.isValidation || unmatched.length > 0) {
            this.errorMessage.set(apiError.message);
          }
        },
      });
  }
}
