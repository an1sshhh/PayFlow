import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { finalize } from 'rxjs/operators';

import { PAGE_PERMISSIONS } from '../app.permissions';
import {
  PfButtonComponent,
  PfCardComponent,
  PfEmptyStateComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfTab,
  PfTabsComponent,
} from '../shared/components';
import { Merchant, MerchantSettings } from '../shared/models';
import { ApiService, UserService } from '../shared/services';
import { MerchantProfileComponent } from './merchant-profile/merchant-profile.component';
import { PaymentConfigurationComponent } from './payment-configuration/payment-configuration.component';
import { SettingsService } from './settings.service';

type SettingsTab = 'profile' | 'payment';

/** Settings of the active merchant: profile and payment configuration. */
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
    PfTabsComponent,
  ],
  templateUrl: './settings.component.html',
  styleUrls: ['./settings.component.scss'],
})
export class SettingsComponent implements OnInit {
  private readonly service = inject(SettingsService);
  private readonly userService = inject(UserService);

  protected readonly merchantId = this.userService.activeMerchantId;
  protected readonly isAdmin = this.userService.isAdmin;
  protected readonly canWriteProfile = this.userService.canWritePage(PAGE_PERMISSIONS.settings);
  protected readonly canWritePayment = this.userService.canWritePage(
    PAGE_PERMISSIONS.paymentConfiguration,
  );
  protected readonly canViewPayment = this.userService.canViewPage(
    PAGE_PERMISSIONS.paymentConfiguration,
  );

  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly merchant = signal<Merchant | null>(null);
  protected readonly settings = computed<MerchantSettings | null>(
    () => this.merchant()?.settings ?? null,
  );

  protected readonly tabs = computed<PfTab[]>(() => [
    { id: 'profile', label: 'Merchant profile', icon: 'merchant' },
    ...(this.canViewPayment
      ? [{ id: 'payment', label: 'Payment configuration', icon: 'sliders' } as PfTab]
      : []),
  ]);
  protected readonly activeTab = signal<SettingsTab>('profile');

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    const id = this.merchantId();
    if (!id) {
      return;
    }
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .getMerchant(id)
      .pipe(finalize(() => this.loading.set(false)))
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
    if (this.isAdmin()) {
      this.userService.loadMerchants().subscribe();
    }
  }

  protected onSettingsSaved(settings: MerchantSettings): void {
    this.merchant.update((current) => (current ? { ...current, settings } : current));
  }
}
