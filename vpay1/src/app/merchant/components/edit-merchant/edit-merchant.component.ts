import { Component, OnDestroy, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TimeoutError } from 'rxjs';
import { finalize, timeout } from 'rxjs/operators';

import { MENU_PERMISSIONS } from '../../../app.permissions';
import {
  BreadcrumbItem,
  PfBadgeComponent,
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfPageHeaderComponent,
  PfSpinnerComponent,
  PfTab,
  PfTabsComponent,
} from '../../../shared/components';
import { Merchant } from '../../../shared/models';
import { ApiService, SimpleAccessService, ToasterService } from '../../../shared/services';
import { MerchantTabSave } from '../../merchant.models';
import { MerchantService } from '../../merchant.service';
import { AcquirerMerchantComponent } from './components/acquirer-merchant/acquirer-merchant.component';
import { BankServiceComponent } from './components/bank-service/bank-service.component';
import { BasicMerchantComponent } from './components/basic-merchant/basic-merchant.component';
import { OtherSettingsComponent } from './components/other-settings/other-settings.component';
import { PgpDecryptionComponent } from './components/pgp-decryption/pgp-decryption.component';
import { SftpDetailsComponent } from './components/sftp-details/sftp-details.component';
import { SmartRoutingRuleComponent } from './components/smart-routing-rule/smart-routing-rule.component';
import { TerminalsComponent } from './components/terminals/terminals.component';
import { VelocityMonitoringComponent } from './components/velocity-monitoring/velocity-monitoring.component';
import { WebhookComponent } from './components/webhook/webhook.component';

export type MerchantTabId =
  | 'basic'
  | 'bank'
  | 'acquirers'
  | 'other'
  | 'velocity'
  | 'routing'
  | 'webhooks'
  | 'sftp'
  | 'pgp'
  | 'terminals'
  | 'cif';

/** Tabs saved by the shared footer; the others act from dialogs or as you go. */
const FOOTER_TABS: readonly MerchantTabId[] = [
  'basic',
  'bank',
  'other',
  'velocity',
  'sftp',
  'pgp',
  'cif',
];
/** Longest a footer save may take before the page gives up waiting. */
export const SAVE_TIMEOUT_MS = 30_000;

/**
 * Edit / View Merchant: loads the merchant once and hands it to the active tab. The footer's
 * Save calls the active tab's save(); `view/:id` (or a role without Edit) is read-only.
 */
@Component({
  selector: 'app-edit-merchant',
  standalone: true,
  imports: [
    AcquirerMerchantComponent,
    BankServiceComponent,
    BasicMerchantComponent,
    OtherSettingsComponent,
    PgpDecryptionComponent,
    SftpDetailsComponent,
    SmartRoutingRuleComponent,
    TerminalsComponent,
    VelocityMonitoringComponent,
    WebhookComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfPageHeaderComponent,
    PfSpinnerComponent,
    PfTabsComponent,
  ],
  templateUrl: './edit-merchant.component.html',
  styleUrls: ['./edit-merchant.component.scss'],
})
export class EditMerchantComponent implements OnInit, OnDestroy {
  private readonly service = inject(MerchantService);
  private readonly simpleAccess = inject(SimpleAccessService);
  private readonly toaster = inject(ToasterService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly merchantTabs: PfTab[] = [
    { id: 'basic', label: 'Basic' },
    { id: 'bank', label: 'Bank services' },
    { id: 'acquirers', label: 'Acquirers' },
    { id: 'other', label: 'Other settings' },
    { id: 'velocity', label: 'Velocity and monitoring' },
    { id: 'routing', label: 'Smart routing' },
    { id: 'webhooks', label: 'Webhooks' },
    { id: 'sftp', label: 'SFTP details' },
    { id: 'pgp', label: 'PGP decryption' },
    { id: 'terminals', label: 'Terminals' },
    { id: 'cif', label: 'CIF' },
  ];

  protected readonly merchantId = signal('');
  protected readonly viewMode = signal(false);
  protected readonly merchant = signal<Merchant | null>(null);
  protected readonly loading = signal(false);
  protected readonly loadError = signal<string | null>(null);
  protected readonly activeTab = signal<string>('basic');
  protected readonly saving = signal(false);

  private readonly canEdit = computed(() =>
    this.simpleAccess.can(MENU_PERMISSIONS.merchants, 'Edit'),
  );
  protected readonly readOnly = computed(() => this.viewMode() || !this.canEdit());
  protected readonly title = computed(() => (this.readOnly() ? 'View merchant' : 'Edit merchant'));
  protected readonly breadcrumbs = computed<BreadcrumbItem[]>(() => [
    { label: 'Merchant list', link: '/merchant-route' },
    { label: this.merchant()?.name ?? this.title() },
  ]);

  private readonly basicTab = viewChild(BasicMerchantComponent);
  private readonly otherTab = viewChild(OtherSettingsComponent);
  private readonly bankTab = viewChild(BankServiceComponent);
  private readonly velocityTab = viewChild(VelocityMonitoringComponent);
  private readonly sftpTab = viewChild(SftpDetailsComponent);
  private readonly pgpTab = viewChild(PgpDecryptionComponent);

  /** The tab the footer saves, when the active tab is one of them. */
  private readonly activeSaveable = computed<MerchantTabSave | null>(() => {
    switch (this.activeTab()) {
      case 'basic':
        return this.basicTab() ?? null;
      case 'other':
      case 'cif':
        return this.otherTab() ?? null;
      case 'bank':
        return this.bankTab() ?? null;
      case 'velocity':
        return this.velocityTab() ?? null;
      case 'sftp':
        return this.sftpTab() ?? null;
      case 'pgp':
        return this.pgpTab() ?? null;
      default:
        return null;
    }
  });
  protected readonly showFooter = computed(
    () =>
      !this.readOnly() &&
      !!this.merchant() &&
      FOOTER_TABS.includes(this.activeTab() as MerchantTabId),
  );
  protected readonly saveDisabled = computed(
    () => this.saving() || !this.activeSaveable() || (this.activeSaveable()?.invalid() ?? true),
  );

  private cancelTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    const snapshot = this.route.snapshot;
    this.merchantId.set(snapshot.paramMap.get('id') ?? '');
    this.viewMode.set(snapshot.data['mode'] === 'view');
    const tab = snapshot.queryParamMap.get('tab');
    if (tab && this.merchantTabs.some((item) => item.id === tab)) {
      this.activeTab.set(tab);
    }
    this.load();
  }

  ngOnDestroy(): void {
    if (this.cancelTimer) {
      clearTimeout(this.cancelTimer);
    }
  }

  protected load(): void {
    const id = this.merchantId();
    if (!id) {
      this.loadError.set('No merchant was given.');
      return;
    }
    this.loading.set(true);
    this.loadError.set(null);
    this.service
      .get(id, true)
      .pipe(finalize(() => this.loading.set(false)))
      .subscribe({
        next: (merchant) => this.merchant.set(merchant),
        error: (error: unknown) => this.loadError.set(ApiService.toApiError(error).message),
      });
  }

  protected onSave(): void {
    const tab = this.activeSaveable();
    if (!tab || this.saving()) {
      return;
    }
    this.saving.set(true);
    tab
      .save()
      .pipe(
        timeout(SAVE_TIMEOUT_MS),
        finalize(() => this.saving.set(false)),
      )
      .subscribe({
        next: (merchant) => {
          if (merchant) {
            this.merchant.set(merchant);
          }
        },
        error: (error: unknown) => {
          this.toaster.error(
            error instanceof TimeoutError
              ? 'Save operation timed out. Please try again.'
              : ApiService.toApiError(error).message,
          );
        },
      });
  }

  protected onCancel(): void {
    // A second click while the first one is still on its way out does nothing.
    if (this.cancelTimer) {
      return;
    }
    this.toaster.info('Edit cancelled. Returning to merchant list.');
    this.cancelTimer = setTimeout(() => void this.router.navigate(['/merchant-route']), 1000);
  }

  /** A tab that saves as you go (acquirers, auto routing, contacts) changed the merchant's settings. */
  protected onChanged(merchant: Merchant): void {
    this.merchant.set(merchant);
  }

  protected manageUsers(): void {
    void this.router.navigate(['/merchant-user-management'], {
      queryParams: { merchantId: this.merchantId() },
    });
  }
}
