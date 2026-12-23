import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';

import { environment } from '../../../../environments/environment';
import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfIconComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfPasswordChecklistComponent,
} from '../../../shared/components';
import { AuthService } from '../../../shared/services/auth.service';
import { ToasterService } from '../../../shared/services/toaster.service';
import { apiErrorMessage, isApiPending } from '../../../shared/utils/api-pending.util';
import { revealErrors } from '../../../shared/utils/form.util';
import { checkPassword } from '../../../shared/utils/password.util';
import { AuthLayoutComponent } from '../auth-layout/auth-layout.component';
import { AuthFlowService, LINK_STORAGE } from '../services/auth-flow.service';
import {
  LINK_PASSWORD_RULES,
  linkPasswordValidator,
  passwordMatchValidator,
} from '../shared/link-password.util';

const LINK_USED_MESSAGE =
  'This reset link has already been used. Please request a new password reset.';
const LINK_ACCESSED_MESSAGE =
  'This reset link has already been accessed. Please request a new password reset.';

/** /auth/reset-password/:id: sets a new password from the one-time link in the reset email. */
@Component({
  selector: 'app-reset-password',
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
    PfPasswordChecklistComponent,
  ],
  templateUrl: './reset-password.component.html',
  styleUrls: ['../shared/auth-form.scss', './reset-password.component.scss'],
})
export class ResetPasswordComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthService);
  private readonly authFlow = inject(AuthFlowService);
  private readonly toaster = inject(ToasterService);

  protected readonly appVersion = environment.appVersion;
  private linkId = '';

  protected readonly submitting = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly linkUsed = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly successMessage = signal('');

  protected readonly newPasswordMessages = {
    required: 'New password is required',
    minlength: 'Password must be at least 12 characters long',
    invalidPassword:
      'Password must contain at least one uppercase letter, one lowercase letter, one number, one special character, and be between 12-16 characters long',
  };
  protected readonly confirmMessages = {
    required: 'Please confirm your password',
    mismatch: 'Passwords do not match',
  };

  protected readonly form = this.fb.nonNullable.group(
    {
      newPassword: ['', [Validators.required, Validators.minLength(12), linkPasswordValidator]],
      confirmPassword: ['', [Validators.required]],
    },
    { validators: passwordMatchValidator('newPassword', 'confirmPassword') },
  );

  private readonly newPassword = toSignal(this.form.controls.newPassword.valueChanges, {
    initialValue: '',
  });
  protected readonly checks = computed(() => checkPassword(this.newPassword(), LINK_PASSWORD_RULES));
  private readonly strong = computed(() => this.checks().every((check) => check.met));

  ngOnInit(): void {
    this.linkId = this.route.snapshot.paramMap.get('id') ?? '';
    if (this.authFlow.isLinkMarked(LINK_STORAGE.resetUsed, this.linkId)) {
      this.markUsed(LINK_USED_MESSAGE);
      return;
    }
    if (this.authFlow.isLinkMarked(LINK_STORAGE.resetAccessed, this.linkId)) {
      this.markUsed(LINK_ACCESSED_MESSAGE);
      return;
    }
    this.authFlow.markLink(LINK_STORAGE.resetAccessed, this.linkId);
  }

  protected submit(): void {
    if (this.submitting()) {
      return;
    }
    if (this.linkUsed()) {
      this.toaster.error('This reset link has already been used.');
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    if (!this.strong()) {
      this.toaster.error('Please enter a stronger password that meets all requirements.');
      return;
    }
    const { newPassword, confirmPassword } = this.form.getRawValue();
    this.submitting.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    this.authFlow
      .resetForgotPassword({ id: this.linkId, password: newPassword, confirmpassword: confirmPassword })
      .subscribe({
        next: (message) => {
          this.submitting.set(false);
          this.authFlow.markLink(LINK_STORAGE.resetUsed, this.linkId);
          this.successMessage.set(message);
          this.toaster.success(message);
          // Any open session is closed; the login page shows the password-changed notice.
          this.auth.signOutLocally('password-changed');
        },
        error: (error: unknown) => {
          this.submitting.set(false);
          if (isApiPending(error)) {
            this.apiPending.set(true);
            return;
          }
          const message = apiErrorMessage(error, 'Password reset failed. Please try again.');
          this.errorMessage.set(message);
        },
      });
  }

  protected requestNewLink(): void {
    void this.router.navigate(['/auth/forgot-password']);
  }

  private markUsed(message: string): void {
    this.linkUsed.set(true);
    this.errorMessage.set(message);
  }
}
