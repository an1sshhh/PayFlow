import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Observable, Subscription, of } from 'rxjs';
import { catchError, finalize, map, startWith, switchMap } from 'rxjs/operators';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfInputComponent,
  PfPasswordChecklistComponent,
  PfSelectComponent,
  PfSpinnerComponent,
} from '../../../shared/components';
import { MerchantAccess, MerchantPermission, User, UserStatus } from '../../../shared/models';
import { ApiService, UserService } from '../../../shared/services';
import {
  MERCHANT_PASSWORD_RULES,
  PASSWORD_MAX_LENGTH,
  applyServerIssues,
  checkPassword,
  passwordRulesValidator,
  revealErrors,
  UserSavedEvent,
} from '../../../shared/utils';
import {
  joinName,
  merchantSelectOptions,
  MerchantUserManagementService,
  splitName,
} from '../../merchant-user-management.service';
import {
  ACCESS_KEYS,
  ACCESS_ROWS,
  AccessPermissionRow,
  MERCHANT_PANEL_ROLE_OPTIONS,
} from '../../merchant-user-management.models';

/** The reference name rule: letters, digits, spaces, '-' and '_'. */
const NAME_PATTERN = /^[A-Za-z0-9\s\-_]+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function nameControl(required = true): FormControl<string> {
  return new FormControl('', {
    nonNullable: true,
    validators: [
      ...(required ? [Validators.required] : []),
      Validators.pattern(NAME_PATTERN),
      Validators.minLength(2),
      Validators.maxLength(50),
    ],
  });
}

function nameErrors(label: string): Record<string, string> {
  return {
    required: `${label} is required`,
    pattern: 'Only letters, numbers, spaces, - and _ are allowed',
    minlength: 'Must be at least 2 characters long',
    maxlength: 'Must not exceed 50 characters',
  };
}

/**
 * Add / edit a merchant user inside the page's "Add User" / "Edit User" modal. The merchant is
 * picked on create and fixed afterwards (the API keeps a user's merchant for life).
 */
@Component({
  selector: 'app-add-user',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfBadgeComponent,
    PfCheckboxComponent,
    PfTableCellDirective,
    PfTableComponent,
    PfPasswordChecklistComponent,
    PfButtonComponent,
    PfInputComponent,
    PfSelectComponent,
    PfSpinnerComponent,
  ],
  templateUrl: './add-user.component.html',
  styleUrls: ['./add-user.component.scss'],
})
export class AddUserComponent {
  private readonly service = inject(MerchantUserManagementService);
  private readonly userService = inject(UserService);
  private readonly destroyRef = inject(DestroyRef);

  readonly editMode = input<boolean>(false);
  readonly userId = input<string | null>(null);
  /** Merchant preselected on create (the page's Merchant filter). */
  readonly merchantId = input<string | null>(null);
  readonly userAdded = output<UserSavedEvent>();
  readonly savingChange = output<boolean>();

  protected readonly passwordMaxLength = PASSWORD_MAX_LENGTH;
  protected readonly statusOptions = this.service.statusOptions();
  protected readonly merchantOptions = computed(() =>
    merchantSelectOptions(this.userService.merchants(), !this.editMode()),
  );
  /** The form's id: the parent's modal footer submits it with `form="<id>"`. */
  readonly formId = input<string>('add-user-form');
  // Read by the parent's modal footer (submit button state).
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly loadFailed = signal(false);
  /** The form is shown (not loading the user, not failed). */
  readonly ready = computed(() => !this.loading() && !this.loadFailed());

  protected readonly form = new FormGroup({
    panelRole: new FormControl<MerchantAccess['role']>('USER', {
      nonNullable: true,
      validators: [Validators.required],
    }),
    firstName: nameControl(),
    lastName: nameControl(false),
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email, Validators.pattern(EMAIL_PATTERN)],
    }),
    password: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(PASSWORD_MAX_LENGTH),
        passwordRulesValidator(MERCHANT_PASSWORD_RULES),
      ],
    }),
    status: new FormControl<UserStatus | null>(null, { validators: [Validators.required] }),
    merchantId: new FormControl<string | null>(null, { validators: [Validators.required] }),
  });

  protected readonly roleOptions = MERCHANT_PANEL_ROLE_OPTIONS;
  protected readonly panelRole = toSignal(this.form.controls.panelRole.valueChanges, {
    initialValue: this.form.controls.panelRole.value,
  });
  protected readonly isAdmin = computed(() => this.panelRole() === 'ADMIN');
  protected readonly accessRows = ACCESS_ROWS;
  protected readonly enabledAccess = signal<ReadonlySet<MerchantPermission>>(new Set());
  protected readonly allAccessSelected = computed(() =>
    ACCESS_KEYS.every((key) => this.enabledAccess().has(key)),
  );
  protected readonly accessColumns: PfTableColumn<AccessPermissionRow>[] = [
    { key: 'select', label: '', width: '44px' },
    { key: 'permission', label: 'Permission' },
    { key: 'access', label: 'Access', width: '120px' },
  ];

  protected readonly firstNameErrors = nameErrors('First name');
  protected readonly lastNameErrors = nameErrors('Last name');
  protected readonly emailErrors = {
    required: 'Email is required',
    email: 'Please enter a valid email address',
    pattern: 'Please enter a valid email address',
  };
  protected readonly passwordErrors = {
    required: 'Password is required',
    maxlength: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`,
  };
  protected readonly statusErrors = { required: 'Status is required' };
  protected readonly merchantErrors = { required: 'Merchant is required' };

  private readonly password = toSignal(
    this.form.controls.password.valueChanges.pipe(startWith(this.form.controls.password.value)),
    { initialValue: '' },
  );
  private readonly passwordTouched = signal(false);
  protected readonly passwordChecks = computed(() =>
    checkPassword(this.password(), MERCHANT_PASSWORD_RULES),
  );
  protected readonly showChecklist = computed(
    () => this.password().length > 0 || this.passwordTouched(),
  );
  readonly invalid = toSignal(
    this.form.statusChanges.pipe(
      startWith(this.form.status),
      map((status) => status !== 'VALID'),
    ),
    { initialValue: true },
  );

  private loadSubscription: Subscription | null = null;

  constructor() {
    effect(() => {
      const edit = this.editMode();
      const id = this.userId();
      untracked(() => this.prepare(edit, id));
    });
  }

  protected isAccessEnabled(row: AccessPermissionRow): boolean {
    return row.id === 'dashboard' || this.isAdmin() || this.enabledAccess().has(row.id);
  }

  protected toggleAccess(row: AccessPermissionRow, enabled: boolean): void {
    if (this.isAdmin() || row.id === 'dashboard') return;
    const next = new Set(this.enabledAccess());
    if (enabled) next.add(row.id);
    else next.delete(row.id);
    this.enabledAccess.set(next);
  }

  protected toggleAllAccess(enabled: boolean): void {
    this.enabledAccess.set(new Set(enabled ? ACCESS_KEYS : []));
  }

  protected onPasswordBlur(): void {
    this.passwordTouched.set(true);
  }

  protected retryLoad(): void {
    this.prepare(this.editMode(), this.userId());
  }

  protected save(): void {
    if (this.saving() || this.loading()) {
      return;
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return;
    }
    const value = this.form.getRawValue();
    const id = this.userId();
    if (!value.status) {
      return;
    }
    const merchantAccess: MerchantAccess = {
      role: value.panelRole,
      permissions:
        value.panelRole === 'ADMIN'
          ? []
          : ACCESS_KEYS.filter((key) => this.enabledAccess().has(key)),
    };
    const name = joinName(value.firstName, value.lastName);
    const edit = this.editMode() && !!id;
    let request: Observable<UserSavedEvent>;
    if (edit) {
      request = this.service
        .update(id, { name, status: value.status, merchantAccess })
        .pipe(map(() => ({ status: true, message: 'User updated successfully' })));
    } else if (value.merchantId) {
      request = this.createUser(
        name,
        value.email.trim(),
        value.password,
        value.merchantId,
        value.status,
        merchantAccess,
      );
    } else {
      return;
    }

    this.setSaving(true);
    request
      .pipe(
        finalize(() => this.setSaving(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (event) => this.userAdded.emit(event),
        error: (error: unknown) => this.userAdded.emit(this.failure(error, edit)),
      });
  }

  private createUser(
    name: string,
    email: string,
    password: string,
    merchantId: string,
    status: UserStatus,
    merchantAccess: MerchantAccess,
  ): Observable<UserSavedEvent> {
    return this.service.create({ name, email, password, merchantId, merchantAccess }).pipe(
      switchMap((response): Observable<UserSavedEvent> => {
        if (status !== 'DISABLED') {
          return of({ status: true, message: 'User added successfully' });
        }
        return this.service.update(response.data.id, { status }).pipe(
          map(() => ({ status: true, message: 'User added successfully' })),
          catchError((error: unknown) =>
            of({
              status: true,
              warning: true,
              message: `User added successfully, but it could not be suspended: ${ApiService.toApiError(error).message}`,
            }),
          ),
        );
      }),
    );
  }

  private failure(error: unknown, edit: boolean): UserSavedEvent {
    const apiError = ApiService.toApiError(error);
    if (apiError.code === 'EMAIL_ALREADY_EXISTS') {
      const message = 'A user with this email already exists';
      this.form.controls.email.setErrors({ server: message });
      this.form.controls.email.markAsTouched();
      return { status: false, message };
    }
    if (apiError.isValidation) {
      applyServerIssues(
        this.form,
        apiError.issues.map((issue) => ({
          ...issue,
          path: issue.path === 'name' ? 'firstName' : issue.path,
        })),
      );
    }
    return {
      status: false,
      message: apiError.message || (edit ? 'Failed to update user' : 'Failed to add user'),
    };
  }

  private prepare(edit: boolean, id: string | null): void {
    this.loadSubscription?.unsubscribe();
    this.loadFailed.set(false);
    this.passwordTouched.set(false);
    this.form.reset({
      panelRole: 'USER',
      firstName: '',
      lastName: '',
      email: '',
      password: '',
      status: null,
      merchantId: edit ? null : this.merchantId(),
    });
    this.enabledAccess.set(new Set());
    const password = this.form.controls.password;
    if (edit) {
      password.disable({ emitEvent: false });
    } else {
      password.enable({ emitEvent: false });
    }
    this.form.updateValueAndValidity();
    if (!this.userService.merchants().length && !this.userService.merchantsLoading()) {
      this.userService.loadMerchants().pipe(takeUntilDestroyed(this.destroyRef)).subscribe();
    }
    if (!edit || !id) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    this.loadSubscription = this.service
      .get(id)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (user: User) => {
          if (user.role !== 'merchant') {
            this.loadFailed.set(true);
            return;
          }
          const { firstName, lastName } = splitName(user.name);
          this.form.patchValue({
            panelRole: user.merchantAccess?.role ?? 'USER',
            firstName,
            lastName,
            email: user.email,
            status: user.status,
            merchantId: user.merchantId,
          });
          this.enabledAccess.set(new Set(user.merchantAccess?.permissions ?? ACCESS_KEYS));
          this.form.markAllAsTouched();
        },
        error: () => this.loadFailed.set(true),
      });
  }

  private setSaving(saving: boolean): void {
    this.saving.set(saving);
    this.savingChange.emit(saving);
  }
}
