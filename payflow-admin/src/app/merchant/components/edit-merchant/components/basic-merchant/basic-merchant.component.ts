import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Observable, Subscription, from, of } from 'rxjs';
import { catchError, finalize, map, switchMap } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCardComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfSelectComponent,
  PfTextAreaComponent,
} from '../../../../../shared/components';
import {
  CURRENCY_OPTIONS,
  Currency,
  Merchant,
  MerchantCredentials,
  MerchantStatus,
  SelectOption,
  UpdateMerchantRequest,
} from '../../../../../shared/models';
import { DatePipe } from '../../../../../shared/pipes';
import {
  ApiService,
  DialogService,
  ToasterService,
  UserService,
} from '../../../../../shared/services';
import { applyServerIssues, revealErrors } from '../../../../../shared/utils';
import { BasicMerchantFormValue, MerchantTabSave } from '../../../../merchant.models';
import { MerchantService, WEBSITE_PATTERN } from '../../../../merchant.service';
import { BasicProfileComponent } from './basic-profile/basic-profile.component';

/** Shown instead of the secret; the same length whatever the secret. */
const SECRET_MASK = '•'.repeat(24);

/** BASIC tab: merchant information, MID and secret, base currency and status. */
@Component({
  selector: 'app-basic-merchant',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    DatePipe,
    PfButtonComponent,
    PfCardComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfSelectComponent,
    PfTextAreaComponent,
    BasicProfileComponent,
  ],
  templateUrl: './basic-merchant.component.html',
  styleUrls: ['./basic-merchant.component.scss'],
})
export class BasicMerchantComponent implements OnInit, MerchantTabSave {
  private readonly service = inject(MerchantService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);
  private readonly userService = inject(UserService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);

  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly statusOptions: SelectOption<MerchantStatus>[] = [
    { value: 'ACTIVE', label: 'Active' },
    { value: 'SUSPENDED', label: 'Suspended' },
  ];

  protected readonly credentials = signal<MerchantCredentials | null>(null);
  protected readonly credentialsLoading = signal(false);
  protected readonly secretMask = SECRET_MASK;
  /** The secret while it is shown; null = hidden (nothing is kept). */
  protected readonly secret = signal<string | null>(null);
  protected readonly revealing = signal(false);
  private credentialsRequest: Subscription | null = null;
  private revealRequest: Subscription | null = null;

  protected readonly form = new FormGroup({
    name: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.minLength(2), Validators.maxLength(120)],
    }),
    contactEmail: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.email],
    }),
    legalName: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(200)] }),
    website: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(300), Validators.pattern(WEBSITE_PATTERN)],
    }),
    businessType: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(80)],
    }),
    defaultCurrency: new FormControl<Currency>('INR', {
      nonNullable: true,
      validators: [Validators.required],
    }),
    status: new FormControl<MerchantStatus>('ACTIVE', { nonNullable: true }),
    reason: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(300)] }),
  });

  private readonly formStatus = signal(this.form.status);
  private readonly statusValue = signal<MerchantStatus>('ACTIVE');

  /** Logo, payment services, settlement currency, timezone and domain. */
  private readonly profileSection = viewChild(BasicProfileComponent);

  private readonly merchantId = computed(() => this.merchant().id);

  readonly invalid = computed(
    () => this.formStatus() === 'INVALID' || (this.profileSection()?.invalid() ?? false),
  );
  /** The Reason field shows once Suspended is chosen for an active merchant. */
  protected readonly suspending = computed(
    () => this.statusValue() === 'SUSPENDED' && this.merchant().status === 'ACTIVE',
  );

  constructor() {
    effect(() => {
      const merchant = this.merchant();
      const readOnly = this.readOnly();
      untracked(() => {
        this.hideSecret();
        this.reset(merchant, readOnly);
      });
    });
    effect(() => {
      const id = this.merchantId();
      untracked(() => this.loadCredentials(id));
    });
    this.destroyRef.onDestroy(() => {
      this.credentialsRequest?.unsubscribe();
      this.hideSecret();
    });
  }

  ngOnInit(): void {
    this.form.statusChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((status) => this.formStatus.set(status));
    this.form.controls.status.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((status) => this.statusValue.set(status));
  }

  /** Profile, then status, then base currency; emits the refreshed merchant. */
  save(): Observable<Merchant | null> {
    if (this.readOnly()) {
      return of(null);
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      this.toaster.error(
        this.form.controls.name.hasError('required')
          ? 'Merchant name is required and cannot be empty.'
          : 'Please fill in all required fields correctly.',
      );
      return of(null);
    }
    const merchant = this.merchant();
    const value = this.form.getRawValue();
    const profile = this.service.buildProfilePatch(merchant, value);
    const statusChanged = value.status !== merchant.status;
    const currencyChanged = value.defaultCurrency !== merchant.settings?.defaultCurrency;
    const section = this.profileSection();
    const sectionDirty = !!section && section.dirty();
    if (sectionDirty) {
      const problem = section.problem();
      if (problem) {
        this.toaster.error(problem);
        return of(null);
      }
    }
    if (!Object.keys(profile).length && !statusChanged && !currencyChanged) {
      if (sectionDirty) {
        return section.save().pipe(
          map((saved) => {
            if (saved) {
              this.toaster.success('Merchant details updated successfully.');
            }
            return null;
          }),
        );
      }
      this.toaster.info('No changes to save.');
      return of(null);
    }
    const confirmed$ = statusChanged ? from(this.confirmStatus(value.status)) : of(true);
    return confirmed$.pipe(
      switchMap((confirmed) => (confirmed ? this.persist(merchant, value, profile) : of(null))),
      switchMap((updated) =>
        updated && sectionDirty ? section.save().pipe(map(() => updated)) : of(updated),
      ),
    );
  }

  /** The eye button: requests the secret on demand, or hides it and drops it from memory. */
  protected toggleSecret(): void {
    if (this.secret()) {
      this.hideSecret();
      return;
    }
    this.revealRequest?.unsubscribe();
    this.revealing.set(true);
    this.revealRequest = this.service
      .revealSecret(this.merchantId())
      .pipe(finalize(() => this.revealing.set(false)))
      .subscribe({
        next: (secret) => this.secret.set(secret),
        // The interceptor already said why; the secret stays masked.
        error: () => this.secret.set(null),
      });
  }

  /** Also cancels a request in flight, so a late answer is never shown. */
  private hideSecret(): void {
    this.revealRequest?.unsubscribe();
    this.revealRequest = null;
    this.secret.set(null);
  }

  private loadCredentials(id: string): void {
    this.credentialsRequest?.unsubscribe();
    this.credentials.set(null);
    this.credentialsLoading.set(true);
    this.credentialsRequest = this.service
      .getCredentials(id)
      .pipe(finalize(() => this.credentialsLoading.set(false)))
      .subscribe({
        next: (credentials) => this.credentials.set(credentials),
        error: () => this.credentials.set(null),
      });
  }

  private persist(
    merchant: Merchant,
    value: BasicMerchantFormValue,
    profile: UpdateMerchantRequest,
  ): Observable<Merchant | null> {
    const id = merchant.id;
    let current: Merchant = merchant;
    const profile$ = Object.keys(profile).length
      ? this.service
          .update(id, profile)
          .pipe(map((updated) => (current = { ...updated, settings: current.settings })))
      : of(current);
    return profile$.pipe(
      switchMap(() =>
        value.status !== merchant.status
          ? this.service
              .setStatus(id, value.status, value.reason.trim() || undefined)
              .pipe(map((updated) => (current = { ...updated, settings: current.settings })))
          : of(current),
      ),
      switchMap(() =>
        value.defaultCurrency !== merchant.settings?.defaultCurrency
          ? this.service
              .updateSettings(id, { defaultCurrency: value.defaultCurrency })
              .pipe(map((settings) => (current = { ...current, settings })))
          : of(current),
      ),
      map((updated) => {
        this.toaster.success('Merchant basic details updated successfully.');
        // Keep the top bar selector (names, suspended marker) in step.
        this.userService.loadMerchants().subscribe();
        return updated;
      }),
      catchError((error: unknown) => {
        const apiError = ApiService.toApiError(error);
        applyServerIssues(this.form, apiError.issues);
        this.toaster.error(apiError.message);
        return of(null);
      }),
    );
  }

  private confirmStatus(status: MerchantStatus): Promise<boolean> {
    const suspend = status === 'SUSPENDED';
    return this.dialog.confirm({
      title: suspend ? 'Suspend merchant' : 'Reactivate merchant',
      message: suspend
        ? 'Its users are signed out and its API keys stop working at once. Payments in progress are not cancelled.'
        : 'Its users can sign in again and its API keys work again.',
      confirmLabel: suspend ? 'Suspend' : 'Reactivate',
      cancelLabel: 'Cancel',
      tone: suspend ? 'warning' : 'primary',
    });
  }

  private reset(merchant: Merchant, readOnly: boolean): void {
    this.form.reset(this.service.toBasicForm(merchant));
    this.statusValue.set(merchant.status);
    if (readOnly) {
      this.form.disable({ emitEvent: false });
    } else {
      this.form.enable({ emitEvent: false });
    }
    this.formStatus.set(this.form.status);
  }
}
