import {
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  model,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCopyButtonComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
} from '../../../shared/components';
import { PASSWORD_HINT, PASSWORD_PATTERN, User } from '../../../shared/models';
import { ApiService, ToasterService } from '../../../shared/services';
import { PASSWORD_MAX_LENGTH, applyServerIssues, revealErrors } from '../../../shared/utils';
import { UserManagementService } from '../../user-management.service';

/**
 * "Reset Password" modal of both user screens: staff set a new password for a user
 * (`POST /core/users/:id/reset-password`). The user's sessions end.
 */
@Component({
  selector: 'app-reset-password',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCopyButtonComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './reset-password.component.html',
  styleUrls: ['./reset-password.component.scss'],
})
export class ResetPasswordComponent {
  private readonly service = inject(UserManagementService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly open = model<boolean>(false);
  readonly user = input<User | null>(null);
  readonly passwordReset = output<User>();

  protected readonly formId = 'reset-password-form';
  protected readonly passwordHint = PASSWORD_HINT;
  protected readonly passwordMaxLength = PASSWORD_MAX_LENGTH;
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly generated = signal<string | null>(null);

  protected readonly form = new FormGroup({
    password: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(PASSWORD_MAX_LENGTH),
        Validators.pattern(PASSWORD_PATTERN),
      ],
    }),
  });
  protected readonly passwordErrors = { required: 'Password is required', pattern: PASSWORD_HINT };

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => {
          this.form.reset({ password: '' });
          this.generated.set(null);
          this.formError.set(null);
        });
      }
    });
  }

  protected generatePassword(): void {
    const password = this.service.generatePassword();
    this.form.controls.password.setValue(password);
    this.form.controls.password.markAsTouched();
    this.generated.set(password);
  }

  protected submit(): void {
    const user = this.user();
    if (!user || this.saving()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    this.saving.set(true);
    this.formError.set(null);
    this.service
      .resetPassword(user.id, this.form.getRawValue().password)
      .pipe(
        finalize(() => this.saving.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => {
          this.toaster.success('Password reset successfully');
          this.passwordReset.emit(response.data);
          this.open.set(false);
        },
        error: (error: unknown) => {
          const apiError = ApiService.toApiError(error);
          const unmatched = applyServerIssues(
            this.form,
            apiError.issues.map((issue) => ({
              ...issue,
              path: issue.path === 'newPassword' ? 'password' : issue.path,
            })),
          );
          if (!apiError.isValidation || unmatched.length) {
            this.formError.set(apiError.message || 'Failed to reset password');
          }
        },
      });
  }
}
