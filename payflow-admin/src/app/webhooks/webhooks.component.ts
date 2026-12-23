import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { PAGE_PERMISSIONS } from '../app.permissions';
import { PfPageHeaderComponent, PfTab, PfTabsComponent } from '../shared/components';
import { UserService } from '../shared/services';
import { WebhookDeliveriesComponent } from './components/webhook-deliveries/webhook-deliveries.component';
import { WebhookListComponent } from './components/webhook-list/webhook-list.component';
import { WebhookSignatureHelpComponent } from './components/webhook-signature-help/webhook-signature-help.component';

export type WebhooksTab = 'webhooks' | 'deliveries' | 'signatures';

const TAB_PATHS: Record<WebhooksTab, string[]> = {
  webhooks: ['/webhooks'],
  deliveries: ['/webhooks', 'deliveries'],
  signatures: ['/webhooks', 'signatures'],
};

/**
 * Configurations > Webhook Configuration: the webhook list, the delivery log and the signature
 * guide. Each tab is a sub-route (webhooks.routes.ts).
 */
@Component({
  selector: 'app-webhooks',
  standalone: true,
  imports: [
    PfPageHeaderComponent,
    PfTabsComponent,
    WebhookDeliveriesComponent,
    WebhookListComponent,
    WebhookSignatureHelpComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './webhooks.component.html',
  styleUrls: ['./webhooks.component.scss'],
})
export class WebhooksComponent {
  private readonly userService = inject(UserService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);

  protected readonly tab = signal<WebhooksTab>(
    (this.route.snapshot.data['tab'] as WebhooksTab | undefined) ?? 'webhooks',
  );
  protected readonly initialEndpointId = this.route.snapshot.queryParamMap.get('endpointId');
  protected readonly webhookCount = signal<number | null>(null);

  protected readonly canViewDeliveries = computed(() =>
    this.userService.canViewPage(PAGE_PERMISSIONS.webhookDeliveries),
  );

  protected readonly tabs = computed<PfTab[]>(() => [
    { id: 'webhooks', label: 'Webhooks', icon: 'webhook', count: this.webhookCount() },
    ...(this.canViewDeliveries()
      ? [{ id: 'deliveries', label: 'Deliveries', icon: 'send' } satisfies PfTab]
      : []),
    { id: 'signatures', label: 'Verify signatures', icon: 'shield' },
  ]);

  protected selectTab(tabId: string): void {
    const tab = tabId as WebhooksTab;
    if (tab !== this.tab() && TAB_PATHS[tab]) {
      void this.router.navigate(TAB_PATHS[tab]);
    }
  }
}
