import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { PfListItem } from '../shared/components';
import {
  ACTIVITY_RESOURCE_TYPES,
  ActivityLog,
  ActivityLogListQuery,
  ApiResponse,
  SelectOption,
} from '../shared/models';
import { ApiService } from '../shared/services';

/** Activity actions of the API (`src/types/activityActions.js`), grouped for the filter. */
export const ACTIVITY_ACTIONS: readonly string[] = [
  'auth.registered',
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.password_changed',
  'merchant.created',
  'merchant.updated',
  'merchant.status_changed',
  'merchant.settings_updated',
  'user.created',
  'user.updated',
  'user.disabled',
  'user.deleted',
  'api_key.created',
  'api_key.rotated',
  'api_key.revoked',
  'gateway.updated',
  'gateway.transactions_synced',
  'gateway.circuit_reset',
  'gateway.health_checked',
  'routing_rule.created',
  'routing_rule.updated',
  'routing_rule.deleted',
  'payment.created',
  'payment.captured',
  'payment.cancelled',
  'payment.synced',
  'refund.created',
  'webhook_endpoint.created',
  'webhook_endpoint.updated',
  'webhook_endpoint.deleted',
  'webhook_endpoint.secret_rotated',
  'webhook_endpoint.test_sent',
  'webhook_delivery.replayed',
  'settlement.generated',
  'reconciliation.started',
  'discrepancy.updated',
  'discrepancy.injected',
];

const RESOURCE_LABELS: Record<string, string> = {
  User: 'User',
  Merchant: 'Merchant',
  MerchantSettings: 'Merchant settings',
  ApiKey: 'API key',
  Gateway: 'Gateway',
  RoutingRule: 'Routing rule',
  Payment: 'Payment',
  Refund: 'Refund',
  WebhookEndpoint: 'Webhook endpoint',
  WebhookDelivery: 'Webhook delivery',
  Settlement: 'Settlement',
  ReconciliationReport: 'Reconciliation report',
  Discrepancy: 'Discrepancy',
};

/** Panel routes of the resources that have a page of their own. */
const RESOURCE_LINKS: Record<string, (id: string) => string[]> = {
  Payment: (id) => ['/transactions', id],
};

const ACTION_LABELS: Record<string, string> = {
  'auth.registered': 'Merchant registered',
  'auth.login': 'Signed in',
  'auth.login_failed': 'Sign-in failed',
  'auth.logout': 'Signed out',
  'auth.password_changed': 'Password changed',
  'webhook_endpoint.test_sent': 'Webhook test sent',
};

/** "api_key.created" -> "API key created", "routing_rule.updated" -> "Routing rule updated". */
export function actionLabel(action: string): string {
  if (ACTION_LABELS[action]) {
    return ACTION_LABELS[action];
  }
  const words = action
    .split(/[._]/)
    .filter(Boolean)
    .map((word) => (word === 'api' ? 'API' : word.toLowerCase()))
    .join(' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}

/** The activity log (CONTRACT 13.5): who changed what, when. */
@Injectable({ providedIn: 'root' })
export class ActivityListService {
  private readonly api = inject(ApiService);

  list(query: ActivityLogListQuery): Observable<ApiResponse<ActivityLog[]>> {
    return this.api.get<ActivityLog[]>('activity-logs', query);
  }

  actionOptions(): SelectOption[] {
    return ACTIVITY_ACTIONS.map((action) => ({ value: action, label: actionLabel(action) }));
  }

  resourceTypeOptions(): SelectOption[] {
    return ACTIVITY_RESOURCE_TYPES.map((type) => ({ value: type, label: this.resourceLabel(type) }));
  }

  resourceLabel(type: string | null | undefined): string {
    return type ? (RESOURCE_LABELS[type] ?? type) : '-';
  }

  resourceLink(entry: ActivityLog): string[] | null {
    const link = entry.resourceId ? RESOURCE_LINKS[entry.resourceType] : undefined;
    return link && entry.resourceId ? link(entry.resourceId) : null;
  }

  actorLabel(entry: ActivityLog): string {
    const actor = entry.actor;
    switch (actor?.type) {
      case 'user':
        return actor.email ?? actor.id;
      case 'api_key':
        return `API key ${actor.id}`;
      case 'gateway':
        return `Gateway ${actor.id}`;
      case 'system':
        return `System (${actor.id})`;
      default:
        return '-';
    }
  }

  detailItems(entry: ActivityLog): PfListItem[] {
    return [
      { label: 'Activity id', value: entry.id, type: 'code', copyable: true },
      { label: 'Action', value: entry.action, type: 'code' },
      { label: 'Resource', value: this.resourceLabel(entry.resourceType) },
      { label: 'Resource id', value: entry.resourceId, type: 'code', copyable: !!entry.resourceId },
      { label: 'Actor', value: this.actorLabel(entry), hint: entry.actor?.role ?? entry.actor?.type },
      { label: 'Merchant', value: entry.merchantId ?? 'Platform', type: entry.merchantId ? 'code' : 'text' },
      { label: 'Request id', value: entry.requestId, type: 'code', copyable: !!entry.requestId },
      { label: 'IP address', value: entry.ip },
      { label: 'When', value: entry.createdAt, type: 'date' },
      { label: 'User agent', value: entry.userAgent, fullWidth: true },
    ];
  }

  hasChanges(entry: ActivityLog): boolean {
    return !!entry.changes && (entry.changes.before !== null || entry.changes.after !== null);
  }

  hasMetadata(entry: ActivityLog): boolean {
    return !!entry.metadata && Object.keys(entry.metadata).length > 0;
  }
}
