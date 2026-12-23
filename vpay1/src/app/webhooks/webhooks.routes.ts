import { Routes } from '@angular/router';

import { PAGE_PERMISSIONS } from '../app.permissions';
import { adminPermissionGuard } from '../shared/guards/admin-permission.guard';
import type { WebhooksTab } from './webhooks.component';

/**
 * Configurations > Webhook Configuration (/webhooks). The parent route in app.routes.ts checks
 * the menu entry; the delivery pages additionally need the Webhooks / Deliveries API entry.
 */
export const WEBHOOKS_ROUTES: Routes = [
  {
    path: '',
    title: 'Webhook configuration - PayFlow',
    data: { tab: 'webhooks' satisfies WebhooksTab },
    loadComponent: () => import('./webhooks.component').then((c) => c.WebhooksComponent),
  },
  {
    path: 'deliveries',
    title: 'Webhook deliveries - PayFlow',
    canActivate: [adminPermissionGuard],
    data: {
      tab: 'deliveries' satisfies WebhooksTab,
      permission: PAGE_PERMISSIONS.webhookDeliveries,
    },
    loadComponent: () => import('./webhooks.component').then((c) => c.WebhooksComponent),
  },
  {
    path: 'signatures',
    title: 'Verify webhook signatures - PayFlow',
    data: { tab: 'signatures' satisfies WebhooksTab },
    loadComponent: () => import('./webhooks.component').then((c) => c.WebhooksComponent),
  },
  {
    path: 'deliveries/:deliveryId',
    title: 'Webhook delivery - PayFlow',
    canActivate: [adminPermissionGuard],
    data: { permission: PAGE_PERMISSIONS.webhookDeliveries },
    loadComponent: () =>
      import('./components/webhook-delivery-view/webhook-delivery-view.component').then(
        (c) => c.WebhookDeliveryViewComponent,
      ),
  },
];
