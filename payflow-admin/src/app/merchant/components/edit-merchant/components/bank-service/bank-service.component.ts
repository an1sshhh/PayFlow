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
import { ReactiveFormsModule } from '@angular/forms';
import { Observable, of } from 'rxjs';
import { catchError, finalize, map } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfCardComponent,
  PfCheckboxComponent,
  PfEmptyStateComponent,
  PfFieldGroupComponent,
  PfNotificationBannerComponent,
  PfSpinnerComponent,
  PfSwitchComponent,
} from '../../../../../shared/components';
import { Merchant, MerchantPaymentMethods } from '../../../../../shared/models';
import { ApiService, ToasterService } from '../../../../../shared/services';
import { MerchantTabSave } from '../../../../merchant.models';
import { MethodChoice, METHOD_SWITCHES } from './bank-service.models';
import { BankServiceService } from './bank-service.service';

/**
 * BANK SERVICES tab: the payment methods the merchant offers (`/merchants/:id/payment-methods`),
 * per method and per bank / wallet ("All" or a list). They decide what the hosted checkout shows
 * the merchant's customers; payments are never refused because of them. Saved by the edit
 * page's footer.
 */
@Component({
  selector: 'app-bank-service',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    PfButtonComponent,
    PfCardComponent,
    PfCheckboxComponent,
    PfEmptyStateComponent,
    PfFieldGroupComponent,
    PfNotificationBannerComponent,
    PfSpinnerComponent,
    PfSwitchComponent,
  ],
  templateUrl: './bank-service.component.html',
  styleUrls: ['./bank-service.component.scss'],
})
export class BankServiceComponent implements OnInit, MerchantTabSave {
  private readonly service = inject(BankServiceService);
  private readonly toaster = inject(ToasterService);
  private readonly destroyRef = inject(DestroyRef);

  readonly merchant = input.required<Merchant>();
  readonly readOnly = input<boolean>(false);

  protected readonly methodSwitches = METHOD_SWITCHES;
  protected readonly form = this.service.createForm();

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  /** True once the merchant's methods were read, so they may be replaced. */
  private readonly loaded = signal(false);
  protected readonly bankChoices = signal<MethodChoice[]>([]);
  protected readonly walletChoices = signal<MethodChoice[]>([]);
  private readonly version = signal(0);

  /** Nothing can be saved before the methods were read. */
  readonly invalid = computed(() => !this.loaded());

  protected readonly netbankingOn = computed(() => {
    this.version();
    return this.form.controls.enabled.controls.netbanking.value;
  });
  protected readonly walletOn = computed(() => {
    this.version();
    return this.form.controls.enabled.controls.wallet.value;
  });
  protected readonly noBanks = computed(() => {
    this.version();
    return this.noneTicked('banks');
  });
  protected readonly noWallets = computed(() => {
    this.version();
    return this.noneTicked('wallets');
  });

  constructor() {
    effect(() => {
      this.readOnly();
      untracked(() => this.syncState());
    });
  }

  ngOnInit(): void {
    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.version.update((value) => value + 1);
    });
    for (const list of [this.form.controls.banks, this.form.controls.wallets]) {
      list.controls.all.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
        this.service.syncList(list, this.readOnly());
      });
    }
    this.reload();
  }

  protected reload(): void {
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .load(this.merchant().id)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (page) => {
          this.bankChoices.set(this.service.choices(page.banks, page.methods.netbanking.banks));
          this.walletChoices.set(this.service.choices(page.wallets, page.methods.wallet.wallets));
          this.apply(page.methods);
          this.loaded.set(true);
        },
        error: (error: unknown) =>
          this.loadError.set(
            ApiService.toApiError(error).message || 'Failed to load the payment methods.',
          ),
      });
  }

  save(): Observable<Merchant | null> {
    if (this.readOnly() || !this.loaded()) {
      return of(null);
    }
    return this.service.save(this.merchant().id, this.service.toRequest(this.form)).pipe(
      map((saved) => {
        this.apply(saved);
        this.toaster.success('Bank services saved successfully.');
        return null;
      }),
      // The interceptor already showed the error; the form keeps the edits.
      catchError(() => of(null)),
    );
  }

  private apply(methods: MerchantPaymentMethods): void {
    this.service.fill(this.form, methods, this.bankChoices(), this.walletChoices());
    this.syncState();
    this.version.update((value) => value + 1);
  }

  /** Read-only disables everything; "All" locks its list. */
  private syncState(): void {
    if (this.readOnly()) {
      this.form.disable({ emitEvent: false });
    } else {
      this.form.enable({ emitEvent: false });
    }
    this.service.syncList(this.form.controls.banks, this.readOnly());
    this.service.syncList(this.form.controls.wallets, this.readOnly());
  }

  private noneTicked(list: 'banks' | 'wallets'): boolean {
    const group = this.form.controls[list];
    return (
      !group.controls.all.value &&
      !Object.values(group.controls.codes.controls).some((control) => control.value)
    );
  }
}
