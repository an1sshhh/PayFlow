import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { finalize } from 'rxjs/operators';

import { MENU_PERMISSIONS, PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSpinnerComponent,
  PfTab,
  PfTabsComponent,
} from '../shared/components';
import { Merchant, MerchantSettings } from '../shared/models';
import { ApiService, SimpleAccessService, UserService } from '../shared/services';
import { MerchantProfileComponent } from './components/merchant-profile/merchant-profile.component';
import { PaymentConfigurationComponent } from './components/payment-configuration/payment-configuration.component';
import { SettingsService } from './settings.service';

type SettingsTab = 'profile' | 'payment';

/**
 * Configurations > Merchant Configuration: single-form tabs for the active merchant (the
 * reference panel's configuration pattern: load on init, Save / Discard only with Edit, inputs
 * read-only without).
 */
@Component({
  selector: 'app-settings',
  standalone: true,
  imports: [
    MerchantProfileComponent,
    PaymentConfigurationComponent,
    PfButtonComponent,
    PfCardComponent,
    PfEmptyStateComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSpinnerComponent,
    PfTabsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './settings.component.html',
  styleUrls: ['./settings.component.scss'],
})
export class SettingsComponent implements OnInit {
  private readonly service = inject(SettingsService);
  private readonly userService = inject(UserService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly merchantId = this.userService.activeMerchantId;
  protected readonly isStaff = this.userService.isStaff;
  protected readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.merchantConfig, 'Edit'),
  );
  protected readonly canViewPayment = computed(() =>
    this.userService.canViewPage(PAGE_PERMISSIONS.paymentConfiguration),
  );

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly merchant = signal<Merchant | null>(null);
  protected readonly settings = computed<MerchantSettings | null>(
    () => this.merchant()?.settings ?? null,
  );

  protected readonly tabs = computed<PfTab[]>(() => [
    { id: 'profile', label: 'Merchant profile', icon: 'merchant' },
    ...(this.canViewPayment()
      ? [{ id: 'payment', label: 'Payment configuration', icon: 'sliders' } satisfies PfTab]
      : []),
  ]);
  protected readonly activeTab = signal<SettingsTab>('profile');

  private loadSubscription: Subscription | null = null;

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    const id = this.merchantId();
    if (!id) {
      return;
    }
    // Reload and "Try again" replace a request still running.
    this.loadSubscription?.unsubscribe();
    this.loading.set(true);
    this.loadError.set(null);
    this.loadSubscription = this.service
      .getMerchant(id)
      .pipe(
        finalize(() => this.loading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (response) => this.merchant.set(response.data),
        error: (error: unknown) => this.loadError.set(ApiService.toApiError(error).message),
      });
  }

  protected selectTab(tab: string): void {
    this.activeTab.set(tab === 'payment' ? 'payment' : 'profile');
  }

  protected onProfileSaved(merchant: Merchant): void {
    this.merchant.update((current) => ({ ...merchant, settings: current?.settings }));
    if (this.isStaff()) {
      // The top bar merchant picker shows the display name.
      this.userService.loadMerchants().subscribe();
    }
  }

  protected onSettingsSaved(settings: MerchantSettings): void {
    this.merchant.update((current) => (current ? { ...current, settings } : current));
  }
}
