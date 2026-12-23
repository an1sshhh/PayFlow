import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCardComponent,
  PfInputComponent,
  PfTabsComponent,
} from '../shared/components';
import type { PfTab } from '../shared/components';
import { PASSWORD_HINT, PASSWORD_PATTERN, ROLE_LABELS } from '../shared/models';
import { ApiService, AuthService, ToasterService, UserService } from '../shared/services';
import { applyServerIssues, revealErrors } from '../shared/utils';
import { AccountInformationComponent } from './account-information/account-information.component';
import { CustomerInfoComponent } from './customer-info/customer-info.component';
import { PasswordStrengthComponent } from './password-strength/password-strength.component';
import { isStrongPassword } from './password-strength/password-strength.util';
import {
  ProfileService,
  ProfileTab,
  initialsOf,
  joinPersonName,
  lastLoginDisplay,
  splitPersonName,
} from './profile.service';
import { PASSWORD_MISMATCH_MESSAGE, matchesField, notBlank } from './profile.validators';

/** First / Last Name: alphabets (and the spaces of a multi-word last name), as in the reference. */
const PERSON_NAME_PATTERN = /^[A-Za-z]+(?: [A-Za-z]+)*$/;

/** Delay between a successful password change and the forced sign-out. */
export const PASSWORD_CHANGED_SIGN_OUT_MS = 2000;

export type { ProfileTab } from './profile.service';

const PROFILE_TABS: readonly PfTab[] = [
  { id: 'personal', label: 'Personal information', icon: 'user' },
  { id: 'account', label: 'Account information', icon: 'settings' },
  { id: 'password', label: 'Change password', icon: 'lock' },
];

/**
 * Profile Settings of the signed-in user: a summary card (avatar, email, role, merchant, last
 * login, Logout) and two tabs, Personal Information and Change Password. Opened from the top
 * bar menu in a modal and served full page at /profile.
 */
@Component({
  selector: 'app-profile',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AccountInformationComponent,
    CustomerInfoComponent,
    PasswordStrengthComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfCardComponent,
    PfInputComponent,
    PfTabsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './profile.component.html',
  styleUrls: ['./profile.component.scss'],
})
export class ProfileComponent {
  /** Tab shown first. */
  readonly initialTab = input<ProfileTab>('personal');
  /** Load the customer info (avatar, company, contact) at once; off in the top bar modal. */
  readonly loadDetails = input<boolean>(false);

  protected readonly userService = inject(UserService);
  private readonly auth = inject(AuthService);
  private readonly profile = inject(ProfileService);
  private readonly toaster = inject(ToasterService);
  private readonly fb = inject(FormBuilder);

  protected readonly tabs = computed(() =>
    this.isSuperAdmin() ? PROFILE_TABS.filter((tab) => tab.id !== 'password') : PROFILE_TABS,
  );
  protected readonly activeTab = linkedSignal<string>(() =>
    this.isSuperAdmin() && this.initialTab() === 'password' ? 'personal' : this.initialTab(),
  );

  protected readonly user = this.userService.user;
  protected readonly merchant = this.userService.merchant;
  protected readonly isSuperAdmin = this.userService.isSuperAdmin;
  protected readonly isMerchantUser = computed(() => this.userService.role() === 'merchant');
  protected readonly initials = computed(() => initialsOf(this.user()?.name));
  protected readonly roleLabel = computed(() => {
    const role = this.userService.role();
    return role ? ROLE_LABELS[role] : '';
  });
  protected readonly merchantLabel = computed(() => {
    const merchant = this.merchant();
    return merchant ? `${merchant.name} (${merchant.id})` : '';
  });
  protected readonly lastLogin = computed(() => lastLoginDisplay(this.user()?.lastLoginAt));

  /** Avatar of the customer info (data URL), shown in the summary card. */
  protected readonly avatar = signal<string | null>(null);

  protected readonly savingPersonal = signal(false);
  protected readonly savingPassword = signal(false);
  /** True between a password change and the forced sign-out. */
  protected readonly passwordChanged = signal(false);
  protected readonly signingOut = signal(false);

  /**
   * First Name and Last Name as in the reference (alphabets only); they are joined into the
   * PayFlow user's single `name` (max 120 characters) on save.
   */
  protected readonly personalForm = this.fb.nonNullable.group({
    firstName: [
      '',
      [Validators.required, notBlank, Validators.pattern(PERSON_NAME_PATTERN), Validators.maxLength(59)],
    ],
    lastName: [
      '',
      [Validators.required, notBlank, Validators.pattern(PERSON_NAME_PATTERN), Validators.maxLength(60)],
    ],
    email: [{ value: '', disabled: true }],
    role: [{ value: '', disabled: true }],
    merchant: [{ value: '', disabled: true }],
  });

  protected readonly passwordForm = this.fb.nonNullable.group({
    currentPassword: ['', [Validators.required]],
    newPassword: ['', [Validators.required, Validators.pattern(PASSWORD_PATTERN)]],
    confirmPassword: ['', [Validators.required, matchesField('newPassword')]],
  });

  protected readonly passwordHint = PASSWORD_HINT;
  protected readonly firstNameMessages = {
    required: 'First name is required.',
    pattern: 'Only alphabets are allowed.',
    maxlength: 'First name must be at most 59 characters.',
  };
  protected readonly lastNameMessages = {
    required: 'Last name is required.',
    pattern: 'Only alphabets are allowed.',
    maxlength: 'Last name must be at most 60 characters.',
  };
  protected readonly newPasswordMessages = {
    required: 'Password is required.',
    pattern: `Password must be ${PASSWORD_HINT}`,
  };
  protected readonly confirmPasswordMessages = { mismatch: PASSWORD_MISMATCH_MESSAGE };

  protected readonly newPassword = toSignal(this.passwordForm.controls.newPassword.valueChanges, {
    initialValue: '',
  });

  constructor() {
    // Keep the read-only details (and the name, unless being edited) in step with the session.
    effect(() => {
      const user = this.user();
      const { firstName, lastName } = this.personalForm.controls;
      this.personalForm.patchValue(
        {
          email: user?.email ?? '',
          role: this.roleLabel(),
          merchant: this.merchantLabel(),
        },
        { emitEvent: false },
      );
      if (!firstName.dirty && !lastName.dirty) {
        this.resetNameFields(user?.name);
      }
      for (const control of [firstName, lastName]) {
        if (this.isSuperAdmin()) {
          control.enable({ emitEvent: false });
        } else {
          control.disable({ emitEvent: false });
        }
      }
    });

    this.passwordForm.controls.newPassword.valueChanges
      .pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe(() => this.passwordForm.controls.confirmPassword.updateValueAndValidity());
  }

  protected savePersonal(): void {
    const user = this.user();
    if (!user || !this.isSuperAdmin() || this.savingPersonal()) {
      return;
    }
    if (this.personalForm.invalid) {
      revealErrors(this.personalForm);
      return;
    }
    const { firstName, lastName } = this.personalForm.getRawValue();
    this.savingPersonal.set(true);
    this.profile.updateName(user.id, joinPersonName(firstName, lastName)).subscribe({
      next: () => {
        this.savingPersonal.set(false);
        this.resetNameFields(this.user()?.name);
        this.toaster.success('Personal information updated successfully');
      },
      error: (error: unknown) => {
        this.savingPersonal.set(false);
        const apiError = ApiService.toApiError(error);
        applyServerIssues(
          this.personalForm,
          apiError.issues.map((issue) => ({
            ...issue,
            path: issue.path === 'name' ? 'firstName' : issue.path,
          })),
        );
        this.toaster.error(
          apiError.isValidation || apiError.isNetwork || apiError.status >= 500
            ? 'Failed to update personal info'
            : apiError.message || 'Failed to update personal info',
        );
      },
    });
  }

  protected savePassword(): void {
    if (this.isSuperAdmin() || this.savingPassword() || this.passwordChanged()) {
      return;
    }
    if (this.passwordForm.invalid) {
      revealErrors(this.passwordForm);
      return;
    }
    const { currentPassword, newPassword } = this.passwordForm.getRawValue();
    if (!isStrongPassword(newPassword)) {
      this.toaster.warning(
        'Password strength is not sufficient. Please choose a stronger password.',
      );
      return;
    }
    this.savingPassword.set(true);
    this.profile.changePassword(currentPassword, newPassword).subscribe({
      next: () => {
        this.savingPassword.set(false);
        this.passwordChanged.set(true);
        this.passwordForm.reset();
        this.toaster.success('Password changed successfully');
        // Sign out even if the modal is closed meanwhile: the new password must be used to sign in.
        setTimeout(
          () => this.auth.logout('password-changed').subscribe(),
          PASSWORD_CHANGED_SIGN_OUT_MS,
        );
      },
      error: (error: unknown) => {
        this.savingPassword.set(false);
        const apiError = ApiService.toApiError(error);
        if (apiError.status === 401 || apiError.code === 'INVALID_CREDENTIALS') {
          const current = this.passwordForm.controls.currentPassword;
          current.setErrors({ server: apiError.message });
          current.markAsTouched();
          return;
        }
        const unmatched = applyServerIssues(this.passwordForm, apiError.issues);
        if (!apiError.isValidation || unmatched.length > 0) {
          this.toaster.error(apiError.message || 'Failed to change password');
        }
      },
    });
  }

  private resetNameFields(name: string | null | undefined): void {
    const { firstName, lastName } = splitPersonName(name);
    this.personalForm.controls.firstName.reset(firstName, { emitEvent: false });
    this.personalForm.controls.lastName.reset(lastName, { emitEvent: false });
  }

  /** Password fields refuse copy, cut and paste. */
  protected blockClipboard(event: ClipboardEvent): void {
    event.preventDefault();
    this.toaster.warning(
      event.type === 'paste'
        ? 'Pasting passwords is not allowed for security reasons'
        : 'Copying passwords is not allowed for security reasons',
    );
  }

  protected logout(): void {
    if (this.signingOut()) {
      return;
    }
    this.signingOut.set(true);
    this.auth.logout().subscribe({ complete: () => this.signingOut.set(false) });
  }
}
