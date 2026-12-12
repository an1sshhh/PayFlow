import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Observable } from 'rxjs';
import { finalize, startWith } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCopyButtonComponent,
  PfDrawerComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
} from '../../shared/components';
import {
  ApiResponse,
  CreateUserRequest,
  PASSWORD_HINT,
  PASSWORD_PATTERN,
  User,
  UserRole,
} from '../../shared/models';
import { ApiService, ToasterService, UserService } from '../../shared/services';
import { applyServerIssues, revealErrors } from '../../shared/utils';
import { ROLE_DESCRIPTIONS, UserManagementService } from '../user-management.service';

export type UserFormMode = 'create' | 'edit' | 'password';

/** Add a user, edit name / role, or set a new password (one drawer, three modes). */
@Component({
  selector: 'app-user-form',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCopyButtonComponent,
    PfDrawerComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
  ],
  templateUrl: './user-form.component.html',
  styleUrls: ['./user-form.component.scss'],
})
export class UserFormComponent {
  private readonly service = inject(UserManagementService);
  private readonly userService = inject(UserService);
  private readonly toaster = inject(ToasterService);

  readonly open = model<boolean>(false);
  readonly mode = input<UserFormMode>('create');
  readonly user = input<User | null>(null);
  /** Merchant preselected when the drawer opens from a merchant's page. */
  readonly merchantId = input<string | null>(null);
  readonly saved = output<User>();

  protected readonly formId = 'user-form';
  protected readonly passwordHint = PASSWORD_HINT;
  protected readonly isSuperAdmin = this.userService.isSuperAdmin;
  protected readonly roleOptions = computed(() => this.service.roleOptions(this.isSuperAdmin()));
  protected readonly merchantOptions = this.userService.merchantOptions;
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  /** Password generated in this drawer, shown so it can be handed over. */
  protected readonly generated = signal<string | null>(null);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(120)],
    }),
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    role: new FormControl<UserRole>('merchant', { nonNullable: true }),
    merchantId: new FormControl<string | null>(null),
    password: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(PASSWORD_PATTERN)],
    }),
  });

  private readonly role = toSignal(
    this.form.controls.role.valueChanges.pipe(startWith(this.form.controls.role.value)),
    { initialValue: this.form.controls.role.value },
  );
  protected readonly roleDescription = computed(() => ROLE_DESCRIPTIONS[this.role()] ?? '');
  /** Staff creating a merchant user pick the merchant; staff users have none. */
  protected readonly showMerchant = computed(
    () => this.mode() === 'create' && this.userService.isStaff() && this.role() === 'merchant',
  );

  protected readonly title = computed(() => {
    switch (this.mode()) {
      case 'edit':
        return `Edit ${this.user()?.name ?? 'user'}`;
      case 'password':
        return 'Set a new password';
      default:
        return 'Add user';
    }
  });

  constructor() {
    effect(() => {
      if (this.open()) {
        untracked(() => this.prepare());
      }
    });
    effect(() => {
      const show = this.showMerchant();
      untracked(() => {
        const control = this.form.controls.merchantId;
        if (show) {
          control.setValidators([Validators.required]);
        } else {
          control.clearValidators();
        }
        control.updateValueAndValidity({ emitEvent: false });
      });
    });
  }

  protected generatePassword(): void {
    const password = this.service.generatePassword();
    this.form.controls.password.setValue(password);
    this.form.controls.password.markAsTouched();
    this.generated.set(password);
  }

  protected submit(): void {
    const mode = this.mode();
    const controls = this.form.controls;
    const relevant =
      mode === 'create'
        ? [controls.name, controls.email, controls.role, controls.password, controls.merchantId]
        : mode === 'edit'
          ? [controls.name, controls.role]
          : [controls.password];
    if (relevant.some((control) => control.invalid)) {
      relevant.forEach((control) => control.markAsTouched());
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const user = this.user();
    let request: Observable<ApiResponse<User>>;
    if (mode === 'create') {
      const body: CreateUserRequest = {
        name: value.name.trim(),
        email: value.email.trim(),
        role: value.role,
        password: value.password,
      };
      if (this.showMerchant() && value.merchantId) {
        body.merchantId = value.merchantId;
      }
      request = this.service.create(body);
    } else if (mode === 'edit' && user) {
      request = this.service.update(user.id, { name: value.name.trim(), role: value.role });
    } else if (user) {
      request = this.service.resetPassword(user.id, value.password);
    } else {
      return;
    }

    this.saving.set(true);
    this.formError.set(null);
    request.pipe(finalize(() => this.saving.set(false))).subscribe({
      next: (response) => {
        this.toaster.success(response.message || 'User saved');
        this.saved.emit(response.data);
        this.open.set(false);
      },
      error: (error: unknown) => {
        const apiError = ApiService.toApiError(error);
        const issues = apiError.issues.map((issue) => ({
          ...issue,
          path: issue.path === 'newPassword' ? 'password' : issue.path,
        }));
        const unmatched = applyServerIssues(this.form, issues);
        if (apiError.code === 'EMAIL_ALREADY_EXISTS') {
          this.form.controls.email.setErrors({ server: apiError.message });
        } else if (!apiError.isValidation || unmatched.length) {
          this.formError.set(apiError.message);
        }
      },
    });
  }

  private prepare(): void {
    const user = this.user();
    this.generated.set(null);
    this.formError.set(null);
    this.form.reset({
      name: user?.name ?? '',
      email: user?.email ?? '',
      role: user?.role ?? 'merchant',
      merchantId: this.merchantId() ?? this.userService.selectedMerchantId(),
      password: '',
    });
    if (this.mode() === 'create') {
      this.form.controls.email.enable();
    } else {
      this.form.controls.email.disable();
    }
  }
}
