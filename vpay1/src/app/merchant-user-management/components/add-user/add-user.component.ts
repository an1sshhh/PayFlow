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
  PfApiPendingBannerComponent,
  PfBadgeComponent,
  PfButtonComponent,
  PfCheckboxComponent,
  PfMultiSelectComponent,
  PfSwitchComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
  PfInputComponent,
  PfPasswordChecklistComponent,
  PfSelectComponent,
  PfSpinnerComponent,
} from '../../../shared/components';
import { SelectOption, User, UserStatus } from '../../../shared/models';
import { ApiService, ToasterService, UserService } from '../../../shared/services';
import {
  MERCHANT_PASSWORD_RULES,
  PASSWORD_MAX_LENGTH,
  applyServerIssues,
  apiErrorMessage,
  isApiPending,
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
  AccessPermissionRow,
  MERCHANT_PANEL_ROLE_OPTIONS,
  MERCHANT_PHONE_ERRORS,
  MERCHANT_PHONE_PATTERN,
  MerchantAccessMenu,
  MerchantPanelRole,
  MerchantUserExtras,
  buildAccessRows,
  readMerchantUserExtras,
} from '../../merchant-user-management.models';

/** The reference name rule: letters, digits, spaces, '-' and '_'. */
const NAME_PATTERN = /^[A-Za-z0-9\s\-_]+$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function nameControl(): FormControl<string> {
  return new FormControl('', {
    nonNullable: true,
    validators: [
      Validators.required,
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
    PfApiPendingBannerComponent,
    PfBadgeComponent,
    PfCheckboxComponent,
    PfMultiSelectComponent,
    PfSwitchComponent,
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
  private readonly toaster = inject(ToasterService);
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
    firstName: nameControl(),
    lastName: nameControl(),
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

  /**
   * Phone, merchant-panel role, terminals and lock: kept out of `form` (the API user has none of
   * them). Saved after the user through a planned endpoint, only when changed.
   */
  protected readonly extras = new FormGroup({
    phoneNo: new FormControl('', {
      nonNullable: true,
      validators: [Validators.pattern(MERCHANT_PHONE_PATTERN)],
    }),
    role: new FormControl<MerchantPanelRole>('USER', {
      nonNullable: true,
      validators: [Validators.required],
    }),
    terminalIds: new FormControl<string[]>([], { nonNullable: true }),
    locked: new FormControl(false, { nonNullable: true }),
  });
  protected readonly phoneErrors = MERCHANT_PHONE_ERRORS;
  protected readonly roleOptions = MERCHANT_PANEL_ROLE_OPTIONS;
  protected readonly wasLocked = signal(false);

  // Terminals of the selected merchant (planned endpoint)
  protected readonly terminalOptions = signal<SelectOption[]>([]);
  protected readonly terminalsLoading = signal(false);

  // Access Permissions (planned endpoint): merchant-panel pages the user may open
  protected readonly accessMenus = signal<MerchantAccessMenu[]>([]);
  protected readonly accessLoading = signal(false);
  protected readonly accessRows = computed(() => buildAccessRows(this.accessMenus()));
  protected readonly enabledAccess = signal<ReadonlySet<string>>(new Set());
  private readonly accessDirty = signal(false);
  protected readonly allAccessSelected = computed(
    () =>
      this.accessRows().length > 0 &&
      this.accessRows().every((row) => this.enabledAccess().has(row.id)),
  );
  protected readonly accessColumns: PfTableColumn<AccessPermissionRow>[] = [
    { key: 'select', label: '', width: '44px' },
    { key: 'permission', label: 'Permission' },
    { key: 'access', label: 'Access', width: '120px' },
  ];

  /** A planned endpoint of the extras section is not served yet. */
  protected readonly apiPending = signal(false);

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
  private terminalsSubscription: Subscription | null = null;
  /** Id of the user created by the last save (the extras are saved for it). */
  private createdId: string | null = null;

  constructor() {
    effect(() => {
      const edit = this.editMode();
      const id = this.userId();
      untracked(() => this.prepare(edit, id));
    });
    // Terminals belong to one merchant: reload them when the merchant changes.
    this.form.controls.merchantId.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe((merchantId) => this.loadTerminals(merchantId, []));
  }

  protected isAccessEnabled(row: AccessPermissionRow): boolean {
    return this.enabledAccess().has(row.id);
  }

  protected toggleAccess(row: AccessPermissionRow, enabled: boolean): void {
    const next = new Set(this.enabledAccess());
    if (enabled) {
      next.add(row.id);
    } else {
      next.delete(row.id);
    }
    this.enabledAccess.set(next);
    this.accessDirty.set(true);
  }

  protected toggleAllAccess(enabled: boolean): void {
    this.enabledAccess.set(new Set(enabled ? this.accessRows().map((row) => row.id) : []));
    this.accessDirty.set(true);
  }

  private loadAccessMenus(): void {
    if (this.accessMenus().length || this.accessLoading()) {
      return;
    }
    this.accessLoading.set(true);
    this.service
      .accessMenus()
      .pipe(
        finalize(() => this.accessLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (menus) => this.accessMenus.set(menus),
        error: (error: unknown) => this.onExtrasLoadError(error),
      });
  }

  /** Terminals of the merchant; keeps the selected ones that still belong to it. */
  private loadTerminals(merchantId: string | null, keep: readonly string[]): void {
    this.terminalsSubscription?.unsubscribe();
    const control = this.extras.controls.terminalIds;
    this.terminalOptions.set([]);
    if (!merchantId) {
      control.setValue([], { emitEvent: false });
      control.disable({ emitEvent: false });
      this.terminalsLoading.set(false);
      return;
    }
    this.terminalsLoading.set(true);
    this.terminalsSubscription = this.service
      .terminals(merchantId)
      .pipe(
        finalize(() => this.terminalsLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (options) => {
          this.terminalOptions.set(options);
          const valid = keep.filter((id) => options.some((option) => option.value === id));
          control.setValue(valid, { emitEvent: false });
          control.enable({ emitEvent: false });
        },
        error: (error: unknown) => {
          control.setValue([], { emitEvent: false });
          control.disable({ emitEvent: false });
          this.onExtrasLoadError(error);
        },
      });
  }

  private onExtrasLoadError(error: unknown): void {
    if (isApiPending(error)) {
      this.apiPending.set(true);
      return;
    }
    this.toaster.error(apiErrorMessage(error));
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
    if (this.form.invalid || this.extras.invalid) {
      revealErrors(this.form);
      revealErrors(this.extras);
      return;
    }
    const value = this.form.getRawValue();
    const id = this.userId();
    if (!value.status) {
      return;
    }
    const name = joinName(value.firstName, value.lastName);
    const edit = this.editMode() && !!id;
    let request: Observable<UserSavedEvent>;
    if (edit) {
      request = this.service
        .update(id, { name, status: value.status })
        .pipe(map(() => ({ status: true, message: 'User updated successfully' })));
    } else if (value.merchantId) {
      request = this.createUser(
        name,
        value.email.trim(),
        value.password,
        value.merchantId,
        value.status,
      );
    } else {
      return;
    }

    this.setSaving(true);
    request
      .pipe(
        switchMap((event) => this.saveExtras(event, edit ? id : this.createdId)),
        finalize(() => this.setSaving(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (event) => this.userAdded.emit(event),
        error: (error: unknown) => this.userAdded.emit(this.failure(error, edit)),
      });
  }

  /**
   * Saves the extras and the access permissions when they changed. The user itself is saved
   * already, so a failure here is reported as a warning.
   */
  private saveExtras(event: UserSavedEvent, id: string | null): Observable<UserSavedEvent> {
    if (!id || (!this.extras.dirty && !this.accessDirty())) {
      return of(event);
    }
    const value = this.extras.getRawValue();
    const extras: MerchantUserExtras = {
      phoneNo: value.phoneNo,
      role: value.role,
      terminalIds: (value.terminalIds ?? []).map(String),
      locked: value.locked,
      access: [...this.enabledAccess()],
    };
    return this.service.saveExtras(id, extras, this.accessMenus(), this.terminalOptions()).pipe(
      map(() => event),
      catchError((error: unknown) =>
        of({
          status: true,
          warning: true,
          message: isApiPending(error)
            ? `${event.message} Phone, role, terminals, lock and access permissions are not saved yet: the PayFlow API does not serve them.`
            : `${event.message} The phone, role, terminals, lock and access permissions could not be saved: ${apiErrorMessage(error)}`,
        }),
      ),
    );
  }

  private createUser(
    name: string,
    email: string,
    password: string,
    merchantId: string,
    status: UserStatus,
  ): Observable<UserSavedEvent> {
    this.createdId = null;
    return this.service.create({ name, email, password, merchantId }).pipe(
      switchMap((response): Observable<UserSavedEvent> => {
        this.createdId = response.data.id;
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
      firstName: '',
      lastName: '',
      email: '',
      password: '',
      status: null,
      merchantId: edit ? null : this.merchantId(),
    });
    this.extras.reset({ phoneNo: '', role: 'USER', terminalIds: [], locked: false });
    this.extras.controls.locked.disable({ emitEvent: false });
    this.wasLocked.set(false);
    this.enabledAccess.set(new Set());
    this.accessDirty.set(false);
    this.apiPending.set(false);
    this.loadAccessMenus();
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
          const { firstName, lastName } = splitName(user.name);
          this.form.patchValue({
            firstName,
            lastName,
            email: user.email,
            status: user.status,
            merchantId: user.merchantId,
          });
          const extras = readMerchantUserExtras(user);
          this.extras.reset({
            phoneNo: extras.phoneNo,
            role: extras.role,
            terminalIds: extras.terminalIds,
            locked: extras.locked,
          });
          this.wasLocked.set(extras.locked);
          if (extras.locked) {
            this.extras.controls.locked.enable({ emitEvent: false });
          } else {
            this.extras.controls.locked.disable({ emitEvent: false });
          }
          this.enabledAccess.set(new Set(extras.access));
          this.loadTerminals(user.merchantId, extras.terminalIds);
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
