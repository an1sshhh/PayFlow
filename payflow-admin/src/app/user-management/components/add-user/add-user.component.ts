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
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Observable, Subscription, of } from 'rxjs';
import { catchError, finalize, map, startWith, switchMap } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCopyButtonComponent,
  PfInputComponent,
  PfPasswordChecklistComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfSwitchComponent,
} from '../../../shared/components';
import { User, UserStatus } from '../../../shared/models';
import { ApiService } from '../../../shared/services';
import {
  PASSWORD_MAX_LENGTH,
  STAFF_PASSWORD_RULES,
  applyServerIssues,
  apiErrorMessage,
  isApiPending,
  checkPassword,
  passwordRulesValidator,
  revealErrors,
  UserSavedEvent,
} from '../../../shared/utils';
import { UserManagementService } from '../../user-management.service';
import {
  STAFF_PHONE_ERRORS,
  STAFF_PHONE_PATTERN,
  UserExtras,
  readUserExtras,
} from '../../user-management.models';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Rejects { } [ ] in a name. */
function noBrackets(control: AbstractControl): ValidationErrors | null {
  const value = typeof control.value === 'string' ? control.value : '';
  return /[{}[\]]/.test(value) ? { brackets: 'Name cannot contain { } [ ]' } : null;
}

/**
 * Add / edit an Admin, rendered inside the page's "Add User" /
 * "Edit User" modal. Edit mode loads the user by id and hides the password.
 */
@Component({
  selector: 'app-add-user',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfPasswordChecklistComponent,
    PfButtonComponent,
    PfCopyButtonComponent,
    PfInputComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfSwitchComponent,
  ],
  templateUrl: './add-user.component.html',
  styleUrls: ['./add-user.component.scss'],
})
export class AddUserComponent {
  private readonly service = inject(UserManagementService);
  private readonly destroyRef = inject(DestroyRef);

  readonly editMode = input<boolean>(false);
  readonly userId = input<string | null>(null);
  readonly userAdded = output<UserSavedEvent>();
  /** True while a save is in flight (the modal blocks closing). */
  readonly savingChange = output<boolean>();

  protected readonly passwordMaxLength = PASSWORD_MAX_LENGTH;
  protected readonly roleOptions = this.service.staffRoleOptions();
  protected readonly statusOptions = this.service.statusOptions();
  /** The form's id: the parent's modal footer submits it with `form="<id>"`. */
  readonly formId = input<string>('add-user-form');
  // Read by the parent's modal footer (submit button state).
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly loadFailed = signal(false);
  /** The form is shown (not loading the user, not failed). */
  readonly ready = computed(() => !this.loading() && !this.loadFailed());
  protected readonly generated = signal<string | null>(null);

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(120), noBrackets],
    }),
    email: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email, Validators.pattern(EMAIL_PATTERN)],
    }),
    role: new FormControl<'admin' | null>(null, { validators: [Validators.required] }),
    status: new FormControl<UserStatus | null>(null, { validators: [Validators.required] }),
    password: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(PASSWORD_MAX_LENGTH),
        passwordRulesValidator(STAFF_PASSWORD_RULES),
      ],
    }),
  });

  /**
   * Phone number and account lock: kept out of `form` (the API user has neither). Saved after the
   * user through a planned endpoint, only when changed.
   */
  protected readonly extras = new FormGroup({
    phoneNo: new FormControl('', {
      nonNullable: true,
      validators: [Validators.pattern(STAFF_PHONE_PATTERN)],
    }),
    locked: new FormControl(false, { nonNullable: true }),
  });
  protected readonly phoneErrors = STAFF_PHONE_ERRORS;
  /** The loaded user is locked: the switch can only unlock it. */
  protected readonly wasLocked = signal(false);

  protected readonly nameErrors = {
    required: 'Name is required',
    maxlength: 'Name must be at most 120 characters',
  };
  protected readonly emailErrors = {
    required: 'Email is required',
    email: 'Please enter a valid email address',
    pattern: 'Please enter a valid email address',
  };
  protected readonly roleErrors = { required: 'Please select a role' };
  protected readonly statusErrors = { required: 'Please select a status' };
  protected readonly passwordErrors = {
    required: 'Password is required',
    maxlength: `Password must be at most ${PASSWORD_MAX_LENGTH} characters`,
  };

  private readonly password = toSignal(
    this.form.controls.password.valueChanges.pipe(startWith(this.form.controls.password.value)),
    { initialValue: '' },
  );
  protected readonly passwordChecks = computed(() =>
    checkPassword(this.password(), STAFF_PASSWORD_RULES),
  );
  protected readonly showChecklist = computed(() => this.password().length > 0);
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

  protected generatePassword(): void {
    const password = this.service.generatePassword();
    const control = this.form.controls.password;
    control.setValue(password);
    control.markAsDirty();
    control.markAsTouched();
    this.generated.set(password);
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
    if (!value.role || !value.status) {
      return;
    }
    const edit = this.editMode() && !!id;
    const request: Observable<UserSavedEvent> = edit
      ? this.service
          .update(id, { name: value.name.trim(), role: value.role, status: value.status })
          .pipe(map(() => ({ status: true, message: 'User updated successfully' })))
      : this.createUser(
          value.name.trim(),
          value.email.trim(),
          value.role,
          value.status,
          value.password,
        );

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

  /** Id of the user created by the last save (the extras are saved for it). */
  private createdId: string | null = null;

  /**
   * Saves the phone number / lock when the user changed them. The user itself is saved already, so
   * a failure here is reported as a warning.
   */
  private saveExtras(event: UserSavedEvent, id: string | null): Observable<UserSavedEvent> {
    if (!id || !this.extras.dirty) {
      return of(event);
    }
    const value: UserExtras = this.extras.getRawValue();
    return this.service.saveExtras(id, value).pipe(
      map(() => event),
      catchError((error: unknown) =>
        of({
          status: true,
          warning: true,
          message: isApiPending(error)
            ? `${event.message}. Phone number and account lock are not saved yet: the PayFlow API does not serve them.`
            : `${event.message}, but the phone number / account lock could not be saved: ${apiErrorMessage(error)}`,
        }),
      ),
    );
  }

  /** POST, then PATCH the status when "Suspended" was picked (the API creates users active). */
  private createUser(
    name: string,
    email: string,
    role: 'admin',
    status: UserStatus,
    password: string,
  ): Observable<UserSavedEvent> {
    this.createdId = null;
    return this.service.create({ name, email, role, password }).pipe(
      switchMap((response): Observable<UserSavedEvent> => {
        this.createdId = response.data.id;
        if (status !== 'DISABLED') {
          return of({ status: true, message: 'User created successfully' });
        }
        return this.service.update(response.data.id, { status }).pipe(
          map(() => ({ status: true, message: 'User created successfully' })),
          catchError((error: unknown) =>
            of({
              status: true,
              warning: true,
              message: `User created successfully, but it could not be suspended: ${ApiService.toApiError(error).message}`,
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
          path: issue.path === 'newPassword' ? 'password' : issue.path,
        })),
      );
    }
    return {
      status: false,
      message: apiError.message || (edit ? 'Failed to update user' : 'Failed to create user'),
    };
  }

  private prepare(edit: boolean, id: string | null): void {
    this.loadSubscription?.unsubscribe();
    this.generated.set(null);
    this.loadFailed.set(false);
    this.form.reset({ name: '', email: '', role: null, status: null, password: '' });
    this.extras.reset({ phoneNo: '', locked: false });
    this.wasLocked.set(false);
    this.extras.controls.locked.disable({ emitEvent: false });
    const password = this.form.controls.password;
    if (edit) {
      password.disable({ emitEvent: false });
    } else {
      password.enable({ emitEvent: false });
    }
    this.form.updateValueAndValidity();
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
          if (user.role !== 'admin') {
            this.loadFailed.set(true);
            return;
          }
          this.form.patchValue({
            name: user.name,
            email: user.email,
            role: user.role,
            status: user.status,
          });
          const extras = readUserExtras(user);
          this.extras.reset(extras);
          this.wasLocked.set(extras.locked);
          if (extras.locked) {
            this.extras.controls.locked.enable({ emitEvent: false });
          } else {
            this.extras.controls.locked.disable({ emitEvent: false });
          }
        },
        error: () => this.loadFailed.set(true),
      });
  }

  private setSaving(saving: boolean): void {
    this.saving.set(saving);
    this.savingChange.emit(saving);
  }
}
