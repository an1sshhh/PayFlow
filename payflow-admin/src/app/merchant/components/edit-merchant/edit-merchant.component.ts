import { Component, Input, OnInit, inject, ChangeDetectorRef, output, viewChild } from '@angular/core';
import { VmsTabsComponent } from "../../../shared/components/layout-components/vms-tabs/vms-tabs.component";
//port { VmsModalComponent } from "../../../shared/components/layout-components/vms-modal/vms-modal.component";
import { VmsButtonComponent } from "../../../shared/components/forms-components/vms-button/vms-button.component";

import { ApiService } from "../../../shared/services/api.service";
import { environment } from "../../../../environments/environment";
import { Router, ActivatedRoute } from '@angular/router';

import { BasicMerchantComponent } from "./components/basic-merchant/basic-merchant.component";
import { BankServiceComponent } from './components/bank-service/bank-service.component'; // Adjust path as needed
import { AcquirerMerchantComponent } from './components/acquirer-merchant/acquirer-merchant.component';
import { TdrSettingComponent } from './components/tdr-setting/tdr-setting.component';
import { OtherSettingsComponent } from './components/other-settings/other-settings.component';
import { VelocityMonitoringComponent } from './components/velocity-monitoring/velocity-monitoring.component';
import { SmartRoutingRuleComponent } from './components/smart-routing-rule/smart-routing-rule.component';
import { WebhookComponent } from './components/webhook/webhook.component';
import { NotificationsComponent } from './components/notifications/notifications.component';
import { SftpDetailsComponent } from './components/sftp-details/sftp-details.component';
import { PgpDecryptionComponent } from './components/pgp-decryption/pgp-decryption.component';
import { AnalyticsComponent } from './components/analytics/analytics.component';
import { TokenConfigComponent } from './components/token-config/token-config.component';
import { TerminalsComponent } from './components/terminals/terminals.component';
import { McpAccessComponent } from './components/mcp-access/mcp-access.component';
import { VmsToastComponent } from '../../../shared/components/notification-components/vms-toast/vms-toast.component';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';
import { Subject, takeUntil } from 'rxjs';


interface MerchantData {
  id: string;
  name: string;
  status: string;
  // Add other merchant properties as needed
}



@Component({
  selector: 'app-edit-merchant',
  imports: [VmsTabsComponent, BasicMerchantComponent, BankServiceComponent, AcquirerMerchantComponent, TdrSettingComponent, OtherSettingsComponent, VelocityMonitoringComponent, SmartRoutingRuleComponent, WebhookComponent, NotificationsComponent, SftpDetailsComponent, PgpDecryptionComponent, AnalyticsComponent, TokenConfigComponent, TerminalsComponent, McpAccessComponent, VmsButtonComponent, VmsToastComponent],
  templateUrl: './edit-merchant.component.html',
  styleUrl: './edit-merchant.component.scss'
})
export class EditMerchantComponent implements OnInit {
  merchantTabs = [
    { label: 'BASIC', id: 1 },
    { label: 'BANK SERVICES', id: 2 },
    { label: 'ACQUIRERS', id: 3 },
    { label: 'TDR', id: 4 },
    { label: 'OTHER SETTINGS', id: 5 },
    { label: 'VELOCITY & MONITORING', id: 6 },
    { label: 'SMART ROUTING RULE', id: 7 },
    { label: 'WEBHOOKS', id: 8 },
    { label: 'NOTIFICATIONS', id: 9 },
    { label: 'SFTP DETAILS', id: 10 },
    { label: 'PGP DECRYPTION', id: 11 },
    { label: 'ANALYTICS', id: 12 },
    { label: 'TOKEN CONFIG', id: 13 },
    { label: 'TERMINALS', id: 14 },
    { label: 'MCP ACCESS', id: 15 },
  ];
  activeTabIndex = 0;

  /** Terminals saves from its own Add / Edit dialog, so the shared Save and Cancel do nothing there. */
  private readonly terminalsTabIndex = 13;
  /** The MCP Access tab acts as you go (the switch, generate, regenerate, revoke), so it has no Save or Cancel. */
  private readonly mcpAccessTabIndex = 14;

  get showSaveSection(): boolean {
    return this.activeTabIndex !== this.terminalsTabIndex && this.activeTabIndex !== this.mcpAccessTabIndex;
  }

  readonly basicMerchantComponent = viewChild<BasicMerchantComponent>('appBasicMerchant');
  readonly bankServiceComponent = viewChild<BankServiceComponent>('appBankService');
  readonly acquirerMerchantComponent = viewChild<AcquirerMerchantComponent>('appAcquirerMerchant');
  readonly tdrSettingComponent = viewChild<TdrSettingComponent>('appTdrSetting');
  readonly otherSettingsComponent = viewChild<OtherSettingsComponent>('appOtherSettings');
  readonly velocityMonitoringComponent = viewChild<VelocityMonitoringComponent>('appVelocityMonitoring');
  readonly smartRoutingRuleComponent = viewChild<SmartRoutingRuleComponent>('appSmartRoutingRule');
  readonly webhookComponent = viewChild<WebhookComponent>('appWebhook');
  readonly notificationsComponent = viewChild<NotificationsComponent>('appNotifications');
  readonly analyticsComponent = viewChild<AnalyticsComponent>('appAnalytics');
  readonly sftpDetailsComponent = viewChild<SftpDetailsComponent>('appSftpDetails')
  readonly pgpDecryptionComponent = viewChild<PgpDecryptionComponent>('appPgpDecryption')
  readonly tokenConfigComponent = viewChild<TokenConfigComponent>('appTokenConfig');

  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() isModalOpen = true;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() merchantId = '';
  readonly modalClose = output<void>();
  readonly merchantUpdated = output<MerchantData>();
  private readonly ApiService = inject(ApiService);
  private readonly router: Router = inject(Router);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly activatedRoute = inject(ActivatedRoute);

  API_URL = environment.apiUrl;

  // Toast properties
  showToast = false;
  toastMessage = '';
  toastType: 'success' | 'error' | 'warning' | 'info' = 'success';

  // Loading state
  isLoading = false;


  private readonly destroy$ = new Subject<void>();
  private readonly simpleAccessService = inject(SimpleAccessService);
  editAccess: boolean = false;
  ngOnInit(): void {

    this.activatedRoute.paramMap.subscribe(param => {

      this.merchantId = param.get('id') ?? '';
    });

    this.simpleAccessService.getData("Merchant Management", "Merchant List").pipe(takeUntil(this.destroy$)).subscribe(data => {

      if (data?.access?.includes("Edit")) {
        this.editAccess = true;
      }
    });
  }

  onModalClose(): void {
    this.isModalOpen = true;
    // TODO: The 'emit' function requires a mandatory void argument
    this.modalClose.emit();
  }

  onSave(): void { // NOSONAR
    this.isLoading = true;

    // Safety timeout to reset loading state
    const timeoutId = setTimeout(() => {
      if (this.isLoading) {
        console.warn('Save operation timed out, resetting loading state');
        this.isLoading = false;
        this.handleSaveError('Save operation timed out. Please try again.');
      }
    }, 30000); // 30 second timeout

    try {
      // Get the tab name for better user feedback
      const tabNames = ['Basic Details', 'Bank Services', 'Acquirers', 'TDR Settings',
        'Other Settings', 'Velocity & Monitoring', 'Smart Routing Rule', 'Webhooks', 'Notifications', 'SFTP Details', 'PGP Decryption', 'Analytics', 'Token Config', 'Terminals'];
      const currentTabName = tabNames[this.activeTabIndex] ?? 'Current Tab'; // NOSONAR

      // Call the appropriate save method based on active tab
      const basicMerchantComponent = this.basicMerchantComponent();
      const bankServiceComponent = this.bankServiceComponent();
      const acquirerMerchantComponent = this.acquirerMerchantComponent();
      const tdrSettingComponent = this.tdrSettingComponent();
      const otherSettingsComponent = this.otherSettingsComponent();
      const velocityMonitoringComponent = this.velocityMonitoringComponent();
      const smartRoutingRuleComponent = this.smartRoutingRuleComponent();
      const webhookComponent = this.webhookComponent();
      const notificationsComponent = this.notificationsComponent();
      const analyticsComponent = this.analyticsComponent();
      const sftpDetailsComponent=this.sftpDetailsComponent();
      const pgpDecryptionComponent=this.pgpDecryptionComponent();
      const tokenConfigComponent = this.tokenConfigComponent();
      switch (this.activeTabIndex) {
        case 0:
          if (basicMerchantComponent?.save) {
            basicMerchantComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false; // Assume save is synchronous for this example
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('Basic Merchant component not available');
          }
          break;
        case 1:
          if (bankServiceComponent?.save) {
            bankServiceComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false; // Assume save is synchronous for this example
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('Bank Service component not available');
          }
          break;
        case 2:
          if (acquirerMerchantComponent?.save) {
            acquirerMerchantComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('Acquirer Merchant component not available');
          }
          break;
        case 3:
          if (tdrSettingComponent?.save) {
            tdrSettingComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('TDR Setting component not available');
          }
          break;
        case 4:
          if (otherSettingsComponent?.save) {
            otherSettingsComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false; // Reset parent loading since child component manages its own loading
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('Other Settings component not available');
          }
          break;
        case 5:
          if (velocityMonitoringComponent) {
            // Check which tab is active in velocity monitoring
            if (velocityMonitoringComponent.activeTab === 'payout') {
              // Save payout velocity settings
              if (velocityMonitoringComponent.sapayflowoutVelocitySettings) {
                velocityMonitoringComponent.sapayflowoutVelocitySettings();
              }
            } else {
              // Save payin velocity settings
              if (velocityMonitoringComponent.saveVelocitySettings) {
                velocityMonitoringComponent.saveVelocitySettings();
              }
            }
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('Velocity Monitoring component not available');
          }
          break;
        case 6:
          if (smartRoutingRuleComponent?.save) {
            smartRoutingRuleComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false; // Reset parent loading since child component manages its own loading
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('Smart Routing Rule component not available');
          }
          break;
        case 7:
          if (webhookComponent?.saveSendCustomWebhook) {
            webhookComponent.saveSendCustomWebhook();
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.isLoading = false;
          }
          break;
        case 8:
          if (notificationsComponent?.save) {
            notificationsComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.isLoading = false;
          }
          break;
        case 9:
          if (sftpDetailsComponent?.save) {
            sftpDetailsComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.isLoading = false;
          }
          break;
        case 10:
          if (pgpDecryptionComponent?.save) {
            pgpDecryptionComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('PGP Decryption component not available');
          }
          break;
        case 11:
          if (analyticsComponent?.save) {
            analyticsComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.isLoading = false;
          }
          break;
        case 12:
          if (tokenConfigComponent?.save) {
            tokenConfigComponent.save();
            clearTimeout(timeoutId);
            this.isLoading = false;
          } else {
            clearTimeout(timeoutId);
            this.handleSaveError('Token Config component not available');
          }
          break;
        case 13:
          // Terminals are saved one at a time from the Add / Edit terminal dialog.
          clearTimeout(timeoutId);
          this.isLoading = false;
          this.showInfoToast('Terminals are saved from the Add New Terminal / Edit dialog.');
          break;
        default:
          clearTimeout(timeoutId);
          this.handleSaveError('Unknown tab selected');
          break;
      }

    } catch (error) {
      clearTimeout(timeoutId);
      this.handleSaveError('An unexpected error occurred while saving');
      console.error('Error in onSave:', error);
    }
  }

  private handleSaveSuccess(tabName: string): void {
    this.isLoading = false;
    this.showSuccessToast(`${tabName} saved successfully!`);

    // Update merchant data
    const updatedMerchant: MerchantData = {
      id: this.merchantId,
      name: 'Updated Merchant', // This should come from actual data
      status: 'Active'
    };

    this.merchantUpdated.emit(updatedMerchant);
    setTimeout(() => {
      this.showInfoToast('New merchant created successfully! You can continue editing other tabs.');
    }, 1000);

  }

  private handleSaveError(errorMessage: string): void {
    this.isLoading = false;
    this.showErrorToast(errorMessage);
  }

  onCancel(): void {
    // Show confirmation message and navigate back
    this.showInfoToast('Edit cancelled. Returning to merchant list.');

    // Small delay to show toast before navigation
    setTimeout(() => {
      this.router.navigate(['/merchant-route']); // This routes to the main merchant list
    }, 1000);
  }

  // Toast methods
  private showSuccessToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'success';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showErrorToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'error';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  private showInfoToast(message: string): void {
    this.toastMessage = message;
    this.toastType = 'info';
    this.showToast = true;
    this.cdr.detectChanges();
  }

  onToastClosed(): void {
    this.showToast = false;
  }
}


