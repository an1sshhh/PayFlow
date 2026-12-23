import {
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { AbstractControl, FormControl, FormGroup, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms';
import { Observable, of } from 'rxjs';
import { catchError, finalize, map } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCardComponent,
  PfFieldGroupComponent,
  PfInputComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
  PfSelectComponent,
  PfSpinnerComponent,
  PfSwitchComponent,
} from '../../../../../shared/components';
import { CaptureMode, Merchant, MerchantContact, MerchantSettings, SelectOption } from '../../../../../shared/models';
import { ApiService, ToasterService } from '../../../../../shared/services';
import { fromMinorUnits, revealErrors, toMinorUnits } from '../../../../../shared/utils';
import { MerchantConfigService } from '../../../../merchant-config.service';
import { MerchantTabSave } from '../../../../merchant.models';
import { MerchantService } from '../../../../merchant.service';
import { plannedError } from '../../../../merchant.utils';
import { AddContactComponent } from './add-contact/add-contact.component';
import { CifSettingsComponent } from './cif-settings/cif-settings.component';

/** A positive amount in major units with at most 2 decimals. */
function positiveAmount(control: AbstractControl<string>): ValidationErrors | null {
  const text = (control.value ?? '').trim();
  if (!text) {
    return null;
  }
  const minor = toMinorUnits(text);
  return minor === null || minor < 1 ? { amount: true } : null;
}

/** Minimum must not exceed maximum. */
function limitsOrder(group: AbstractControl): ValidationErrors | null {
  const min = toMinorUnits(group.get('minAmount')?.value as string);
  const max = toMinorUnits(group.get('maxAmount')?.value as string);
  return min !== null && max !== null && min > max ? { limits: true } : null;
}

/** True when the fields the form shows are the same (a contacts-only change must not reset it). */
function sameFormSettings(a: MerchantSettings | null, b: MerchantSettings | null): boolean {
  return (
    a?.merchantId === b?.merchantId &&
    a?.captureMode === b?.captureMode &&
    a?.limits?.minAmount === b?.limits?.minAmount &&
    a?.limits?.maxAmount === b?.limits?.maxAmount &&
    a?.permissions?.allowRefund === b?.permissions?.allowRefund &&
    a?.permissions?.allowStatusCheck === b?.permissions?.allowStatusCheck
  );
}

/**
 * OTHER SETTINGS tab: capture mode, the amount limits of one payment, the merchant-wide
 * permissions (Allow Refund, Allow Status Check API) and More Contacts, all on the merchant
 * settings API. With `cifOnly` it is the CIF tab: only the CIF checkout settings (still on the
 * planned `merchant/others/byid` document).
 */
@Component({
  selector: 'app-other-settings',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AddContactComponent,
    CifSettingsComponent,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCardComponent,
    PfFieldGroupComponent,
    PfInputComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
    PfSelectComponent,
    PfSpinnerComponent,
    PfSwitchComponent,
  ],
  templateUrl: './other-settings.component.html',
  styleUrls: ['./other-settings.component.scss'],
})
export class OtherSettingsComponent implements OnInit, MerchantTabSave {
  private readonly service = inject(MerchantService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly config = inject(MerchantConfigService);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);
  /** The CIF tab: only the CIF checkout settings. */
  readonly cifOnly = input<boolean>(false);
  /** The More Contacts dialog saved: the merchant with its new contacts (the page keeps it). */
  readonly changed = output<Merchant>();

  // ── CIF tab (planned endpoint) ───────────────────────────────────────────
  protected readonly cifLoading = signal(false);
  protected readonly apiPending = signal(false);
  private readonly cifTab = viewChild(CifSettingsComponent);

  // ── Settings ─────────────────────────────────────────────────────────────
  protected readonly contactsOpen = signal(false);
  /** The contacts dialog's save is on its way: the dialog cannot be closed meanwhile. */
  protected readonly contactsBusy = signal(false);
  /** The merchant's contacts; replaced when the More Contacts dialog saves. */
  protected readonly contacts = signal<MerchantContact[]>([]);
  protected readonly currency = computed(() => this.merchant().settings?.defaultCurrency ?? 'INR');
  protected readonly captureOptions: SelectOption<CaptureMode>[] = [
    { value: 'auto', label: 'Automatic' },
    { value: 'manual', label: 'Manual' },
  ];
  protected readonly formError = signal<string | null>(null);

  protected readonly form = new FormGroup({
    captureMode: new FormControl<CaptureMode>('auto', { nonNullable: true }),
    limits: new FormGroup(
      {
        minAmount: new FormControl('', {
          nonNullable: true,
          validators: [Validators.required, positiveAmount],
        }),
        maxAmount: new FormControl('', {
          nonNullable: true,
          validators: [Validators.required, positiveAmount],
        }),
      },
      { validators: limitsOrder },
    ),
    permissions: new FormGroup({
      allowRefund: new FormControl(true, { nonNullable: true }),
      allowStatusCheck: new FormControl(true, { nonNullable: true }),
    }),
  });

  /** What the form shows; a change of contacts alone does not reset unsaved form edits. */
  private readonly formSource = computed(() => this.merchant().settings ?? null, { equal: sameFormSettings });
  private readonly formStatus = signal(this.form.status);
  readonly invalid = computed(() => !this.cifOnly() && this.formStatus() === 'INVALID');

  constructor() {
    effect(() => {
      const contacts = this.merchant().settings?.contacts ?? [];
      untracked(() => this.contacts.set(contacts));
    });
    effect(() => {
      const settings = this.formSource();
      const readOnly = this.readOnly();
      untracked(() => {
        this.formError.set(null);
        this.form.reset({
          captureMode: settings?.captureMode ?? 'auto',
          limits: {
            minAmount: fromMinorUnits(settings?.limits.minAmount ?? null),
            maxAmount: fromMinorUnits(settings?.limits.maxAmount ?? null),
          },
          permissions: {
            allowRefund: settings?.permissions?.allowRefund ?? true,
            allowStatusCheck: settings?.permissions?.allowStatusCheck ?? true,
          },
        });
        if (readOnly) {
          this.form.disable({ emitEvent: false });
        } else {
          this.form.enable({ emitEvent: false });
        }
        this.formStatus.set(this.form.status);
      });
    });
  }

  ngOnInit(): void {
    this.form.statusChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((status) => this.formStatus.set(status));
    if (this.cifOnly()) {
      this.loadCif();
    }
  }

  protected onContactsSaved(contacts: MerchantContact[]): void {
    this.contactsBusy.set(false);
    this.contacts.set(contacts);
    const merchant = this.merchant();
    if (merchant.settings) {
      this.changed.emit({ ...merchant, settings: { ...merchant.settings, contacts } });
    }
  }

  /** Loads the CIF settings from the planned merchant document. */
  private loadCif(): void {
    this.cifLoading.set(true);
    this.config
      .getDoc(MerchantConfigService.byId('merchant/others/byid', this.merchant().id))
      .pipe(
        finalize(() => this.cifLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (doc) => {
          this.apiPending.set(false);
          this.cifTab()?.apply(doc);
        },
        error: (error: unknown) => plannedError(error, this.apiPending, this.toaster),
      });
  }

  save(): Observable<Merchant | null> {
    if (this.readOnly()) {
      return of(null);
    }
    return this.cifOnly() ? this.saveCif() : this.saveSettings();
  }

  /** CIF settings: a missing endpoint shows the banner but does not fail the save. */
  private saveCif(): Observable<Merchant | null> {
    const cif = this.cifTab();
    const problem = cif?.validate() ?? null;
    if (problem) {
      this.toaster.error(problem);
      return of(null);
    }
    return this.config.saveMerchant(this.merchant().id, cif ? cif.values() : {}).pipe(
      map(() => {
        this.apiPending.set(false);
        this.toaster.success('CIF settings saved successfully.');
        return null;
      }),
      catchError((error: unknown) => {
        plannedError(error, this.apiPending, this.toaster);
        return of(null);
      }),
    );
  }

  /** Capture mode, amount limits and permissions (the PayFlow settings API). */
  private saveSettings(): Observable<Merchant | null> {
    if (this.form.invalid) {
      revealErrors(this.form);
      this.toaster.error('Please fill in all required fields correctly.');
      return of(null);
    }
    const merchant = this.merchant();
    const value = this.form.getRawValue();
    this.formError.set(null);
    return this.service
      .updateSettings(merchant.id, {
        captureMode: value.captureMode,
        limits: {
          minAmount: toMinorUnits(value.limits.minAmount) ?? 1,
          maxAmount: toMinorUnits(value.limits.maxAmount) ?? 1,
        },
        permissions: value.permissions,
      })
      .pipe(
        map((settings) => {
          this.toaster.success('Other settings updated successfully.');
          return { ...merchant, settings };
        }),
        catchError((error: unknown) => {
          const message = ApiService.toApiError(error).message;
          this.formError.set(message);
          this.toaster.error(message);
          return of(null);
        }),
      );
  }
}
