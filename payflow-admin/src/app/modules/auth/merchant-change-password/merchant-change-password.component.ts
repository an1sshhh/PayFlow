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
  PfSpinnerComponent,
} from '../../../shared/components';
import { ToasterService } from '../../../shared/services/toaster.service';
import { apiErrorMessage, isApiPending } from '../../../shared/utils/api-pending.util';
import { revealErrors } from '../../../shared/utils/form.util';
import {
  MERCHANT_PASSWORD_RULES,
  PASSWORD_MAX_LENGTH,
  checkPassword,
  passwordRulesValidator,
} from '../../../shared/utils/password.util';
import { AuthLayoutComponent } from '../auth-layout/auth-layout.component';
import { AuthFlowService, LINK_STORAGE } from '../services/auth-flow.service';
import { passwordMatchValidator } from '../shared/link-password.util';

const LINK_USED_MESSAGE =
  'This password change link has already been used. Please request a new password change link.';
const LINK_ACCESSED_MESSAGE =
  'This password change link has already been accessed. Please request a new password change link.';
const LINK_INVALID_MESSAGE =
  'This password link is invalid or has expired. Please contact support for a new link.';

/** /auth/merchant-change-password/:id: a new merchant user sets the first password from the emailed link. */
@Component({
  selector: 'app-merchant-change-password',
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
    PfSpinnerComponent,
  ],
  templateUrl: './merchant-change-password.component.html',
  styleUrls: ['../shared/auth-form.scss', './merchant-change-password.component.scss'],
})
export class MerchantChangePasswordComponent implements OnInit {
  private readonly fb = inject(FormBuilder);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly authFlow = inject(AuthFlowService);
  private readonly toaster = inject(ToasterService);

  protected readonly appVersion = environment.appVersion;
  protected readonly passwordMaxLength = PASSWORD_MAX_LENGTH;
  private linkId = '';

  protected readonly verifying = signal(false);
  protected readonly submitting = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly linkUsed = signal(false);
  protected readonly errorMessage = signal('');
  protected readonly successMessage = signal('');

  protected readonly newPasswordMessages = {
    required: 'New password is required',
    minlength: 'Password must be at least 12 characters long',
    passwordRules: 'Password does not meet the requirements listed below',
  };
  protected readonly confirmMessages = {
    required: 'Please confirm your password',
    mismatch: 'Passwords do not match',
  };

  protected readonly form = this.fb.nonNullable.group(
    {
      newPassword: [
        '',
        [
          Validators.required,
          Validators.minLength(12),
          Validators.maxLength(PASSWORD_MAX_LENGTH),
          passwordRulesValidator(MERCHANT_PASSWORD_RULES),
        ],
      ],
      confirmPassword: ['', [Validators.required]],
    },
    { validators: passwordMatchValidator('newPassword', 'confirmPassword') },
  );

  private readonly newPassword = toSignal(this.form.controls.newPassword.valueChanges, {
    initialValue: '',
  });
  /** Live checklist under New password: the merchant user password rules (as Add user). */
  protected readonly checks = computed(() =>
    checkPassword(this.newPassword(), MERCHANT_PASSWORD_RULES),
  );

  ngOnInit(): void {
    this.linkId = this.route.snapshot.paramMap.get('id') ?? '';
    if (this.authFlow.isLinkMarked(LINK_STORAGE.merchantUsed, this.linkId)) {
      this.markUsed(LINK_USED_MESSAGE);
      return;
    }
    if (this.authFlow.isLinkMarked(LINK_STORAGE.merchantAccessed, this.linkId)) {
      this.markUsed(LINK_ACCESSED_MESSAGE);
      return;
    }
    this.authFlow.markLink(LINK_STORAGE.merchantAccessed, this.linkId);
    if (this.linkId) {
      this.verifyLink();
    }
  }

  /** The API checks that the link is valid, unexpired and unused. */
  private verifyLink(): void {
    this.verifying.set(true);
    this.authFlow.verifyMerchantLink(this.linkId).subscribe({
      next: (result) => {
        this.verifying.set(false);
        if (!result.valid) {
          this.markUsed(LINK_INVALID_MESSAGE);
        }
      },
      error: (error: unknown) => {
        this.verifying.set(false);
        if (isApiPending(error)) {
          this.apiPending.set(true);
          return;
        }
        this.toaster.error(apiErrorMessage(error, 'Failed to fetch password data'));
      },
    });
  }

  protected submit(): void {
    if (this.submitting()) {
      return;
    }
    if (this.linkUsed()) {
      this.toaster.error(LINK_USED_MESSAGE);
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const { newPassword, confirmPassword } = this.form.getRawValue();
    this.submitting.set(true);
    this.errorMessage.set('');
    this.successMessage.set('');
    this.authFlow
      .changeMerchantPassword({ id: this.linkId, password: newPassword, confirmpassword: confirmPassword })
      .subscribe({
        next: (message) => {
          this.submitting.set(false);
          this.authFlow.markLink(LINK_STORAGE.merchantUsed, this.linkId);
          this.successMessage.set(message);
          this.toaster.success(message);
          void this.router.navigate(['/auth/login'], { queryParams: { reason: 'password-changed' } });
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

  private markUsed(message: string): void {
    this.linkUsed.set(true);
    this.errorMessage.set(message);
  }
}
