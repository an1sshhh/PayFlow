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
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  AbstractControl,
  FormControl,
  FormControlStatus,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';
import { Observable, of } from 'rxjs';
import { catchError, finalize, map } from 'rxjs/operators';

import {
  PfApiPendingBannerComponent,
  PfButtonComponent,
  PfCardComponent,
  PfInputComponent,
  PfSelectComponent,
  PfSwitchComponent,
  PfValidationMessageComponent,
} from '../../../../../../shared/components';
import { CURRENCY_OPTIONS, Merchant, SelectOption } from '../../../../../../shared/models';
import { ToasterService } from '../../../../../../shared/services';
import { revealErrors } from '../../../../../../shared/utils';
import { MerchantConfigService } from '../../../../../merchant-config.service';
import {
  plannedError,
  readBool,
  readString,
  validateImageFile,
} from '../../../../../merchant.utils';

const LOGO_MAX_BYTES = 5 * 1024 * 1024;
const LOGO_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const DOMAIN_PATTERN = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.[a-z0-9-]{1,63})+$/i;

/** At least one of PAY-IN and PAY-OUT. */
function onePayType(group: AbstractControl): ValidationErrors | null {
  return group.get('allow_payin')?.value || group.get('allow_payout')?.value ? null : { payType: true };
}

function timezoneOptions(): SelectOption<string>[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  const zones = intl.supportedValuesOf ? intl.supportedValuesOf('timeZone') : ['UTC', 'Asia/Kolkata', 'Asia/Dubai'];
  return zones.map((zone) => ({ value: zone, label: zone.replace(/_/g, ' ') }));
}

/**
 * BASIC tab, second part: logo, payment services, settlement currency,
 * timezone and domain of the merchant document (`merchant/basic/byid/:id`, planned endpoint).
 */
@Component({
  selector: 'app-basic-profile',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfApiPendingBannerComponent,
    PfButtonComponent,
    PfCardComponent,
    PfInputComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfValidationMessageComponent,
  ],
  templateUrl: './basic-profile.component.html',
  styleUrls: ['./basic-profile.component.scss'],
})
export class BasicProfileComponent implements OnInit {
  private readonly config = inject(MerchantConfigService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);

  protected readonly currencyOptions = CURRENCY_OPTIONS;
  protected readonly timezones = timezoneOptions();
  protected readonly loading = signal(false);
  protected readonly apiPending = signal(false);
  protected readonly logoError = signal('');
  protected readonly logoUploading = signal(false);
  protected readonly logoName = signal('');

  protected readonly form = new FormGroup(
    {
      allow_payin: new FormControl(true, { nonNullable: true }),
      allow_payout: new FormControl(false, { nonNullable: true }),
      settelement_currency: new FormControl<string | null>(null),
      timezone: new FormControl<string | null>(null),
      domain_name: new FormControl('', {
        nonNullable: true,
        validators: [Validators.maxLength(253), Validators.pattern(DOMAIN_PATTERN)],
      }),
    },
    { validators: onePayType },
  );

  private readonly status = signal<FormControlStatus>('VALID');
  readonly invalid = computed(() => this.status() === 'INVALID');

  constructor() {
    effect(() => {
      const readOnly = this.readOnly();
      untracked(() => {
        if (readOnly) {
          this.form.disable({ emitEvent: false });
        } else {
          this.form.enable({ emitEvent: false });
        }
        this.status.set(this.form.status);
      });
    });
  }

  ngOnInit(): void {
    this.form.statusChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((status) => this.status.set(status));
    const id = this.merchant().id;
    this.loading.set(true);
    this.config
      .getDoc(MerchantConfigService.byId('merchant/basic/byid', id), 'merchantdata')
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (doc) => {
          this.apiPending.set(false);
          this.form.reset({
            allow_payin: readBool(doc, 'allow_payin', true),
            allow_payout: readBool(doc, 'allow_payout'),
            settelement_currency: readString(doc, 'settelement_currency') || null,
            timezone: readString(doc, 'timezone') || null,
            domain_name: readString(doc, 'domain_name'),
          });
        },
        error: (error: unknown) => plannedError(error, this.apiPending, this.toaster),
      });
  }

  /** True when there is something to save. */
  dirty(): boolean {
    return this.form.dirty;
  }

  /** Error to show before saving, or null. */
  problem(): string | null {
    if (this.form.hasError('payType')) {
      return 'Please select at least one pay-type.';
    }
    if (this.form.invalid) {
      revealErrors(this.form);
      return 'Please enter a valid domain name, e.g. pay.example.com.';
    }
    return null;
  }

  /** Saves the document; resolves false on failure (a missing endpoint shows the banner). */
  save(): Observable<boolean> {
    const value = this.form.getRawValue();
    const id = this.merchant().id;
    return this.config
      .saveMerchant(id, {
        ...value,
        domain_name: value.domain_name.trim().toLowerCase(),
      })
      .pipe(
        map(() => {
          this.apiPending.set(false);
          this.form.markAsPristine();
          return true;
        }),
        catchError((error: unknown) => {
          plannedError(error, this.apiPending, this.toaster);
          return of(false);
        }),
      );
  }

  protected async onLogo(event: Event): Promise<void> {
    const target = event.target as HTMLInputElement;
    const file = target.files?.[0] ?? null;
    target.value = '';
    this.logoError.set('');
    if (!file) {
      return;
    }
    const error = await validateImageFile(file, LOGO_MAX_BYTES, LOGO_TYPES);
    if (error) {
      this.logoError.set(error);
      return;
    }
    const body = new FormData();
    body.append('merchant_logo', file, file.name);
    this.logoUploading.set(true);
    this.config
      .post<unknown>(MerchantConfigService.byId('merchant/logo', this.merchant().id), body)
      .pipe(finalize(() => this.logoUploading.set(false)))
      .subscribe({
        next: () => {
          this.logoName.set(file.name);
          this.toaster.success('Merchant logo updated successfully.');
        },
        error: (failure: unknown) => plannedError(failure, this.apiPending, this.toaster),
      });
  }
}
