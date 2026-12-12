import { Component, inject, model, signal } from '@angular/core';
import {
  AbstractControl,
  FormBuilder,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';

import { PfButtonComponent } from '../../../shared/components/forms-components/pf-button/pf-button.component';
import { PfInputComponent } from '../../../shared/components/forms-components/pf-input/pf-input.component';
import { PfDrawerComponent } from '../../../shared/components/layout-components/pf-drawer/pf-drawer.component';
import { PfNotificationBannerComponent } from '../../../shared/components/notification-components/pf-notification-banner/pf-notification-banner.component';
import { PASSWORD_HINT, PASSWORD_PATTERN } from '../../../shared/models/auth.model';
import { ApiService } from '../../../shared/services/api.service';
import { AuthService } from '../../../shared/services/auth.service';
import { ToasterService } from '../../../shared/services/toaster.service';
import { applyServerIssues, revealErrors } from '../../../shared/utils/form.util';

function passwordsMatch(group: AbstractControl): ValidationErrors | null {
  const password = group.get('newPassword')?.value as string | undefined;
  const confirm = group.get('confirmPassword');
  if (!confirm) {
    return null;
  }
  if (confirm.value && password !== confirm.value) {
    confirm.setErrors({ ...(confirm.errors ?? {}), mismatch: true });
  } else if (confirm.hasError('mismatch')) {
    const { mismatch: _removed, ...rest } = confirm.errors ?? {};
    confirm.setErrors(Object.keys(rest).length > 0 ? rest : null);
  }
  return null;
}

/** "Change password" drawer opened from the user menu. */
@Component({
  selector: 'app-change-password',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfDrawerComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './change-password.component.html',
  styleUrls: ['./change-password.component.scss'],
})
export class ChangePasswordComponent {
  readonly open = model<boolean>(false);

  private readonly auth = inject(AuthService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  protected readonly passwordHint = PASSWORD_HINT;
  protected readonly saving = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly form = this.fb.nonNullable.group(
    {
      currentPassword: ['', [Validators.required]],
      newPassword: ['', [Validators.required, Validators.pattern(PASSWORD_PATTERN)]],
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
    const { currentPassword, newPassword } = this.form.getRawValue();
    this.saving.set(true);
    this.auth.changePassword({ currentPassword, newPassword }).subscribe({
      next: () => {
        this.saving.set(false);
        this.toaster.success('Password changed. Other sessions have been signed out.');
        this.close();
      },
      error: (error: unknown) => {
        this.saving.set(false);
        const apiError = ApiService.toApiError(error);
        const unmatched = applyServerIssues(this.form, apiError.issues);
        if (apiError.code === 'INVALID_CREDENTIALS') {
          this.form.controls.currentPassword.setErrors({ server: apiError.message });
          this.form.controls.currentPassword.markAsTouched();
        } else if (!apiError.isValidation || unmatched.length > 0) {
          this.errorMessage.set(apiError.message);
        }
      },
    });
  }

  protected close(): void {
    this.open.set(false);
    this.reset();
  }

  protected reset(): void {
    this.form.reset();
    this.errorMessage.set('');
  }
}
