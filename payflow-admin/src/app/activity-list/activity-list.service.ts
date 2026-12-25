import { Injectable, inject } from '@angular/core';
import { Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';

import { PfListItem } from '../shared/components';
import {
  ACTIVITY_RESOURCE_TYPES,
  ActivityLog,
  ActivityResourceType,
  ApiResponse,
  JsonValue,
  Merchant,
  ROLE_LABELS,
  STAFF_ROLES,
  SelectOption,
  USER_ROLES,
  User,
  UserRole,
} from '../shared/models';
import { ApiService, toData } from '../shared/services';
import { PRECISE_DATE_TIME_FORMAT, formatDateTime, toApiRange } from '../shared/utils';

/** Activity actions the API accepts in the `action` filter (src/types/activityActions.js). */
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
  'merchant.secret_viewed',
  /** Older entries only: the merchant secret can no longer be regenerated. */
  'merchant.credentials_regenerated',
  'merchant.acquirers_updated',
  'merchant.monitoring_rules_updated',
  'merchant.velocity_limits_updated',
  /** Older entries only: merchant acquirers are saved with `merchant.acquirers_updated` now. */
  'merchant.gateway_credentials_updated',
  'merchant.gateway_credentials_status_changed',
  'merchant.gateway_credentials_removed',
  'user.created',
  'user.updated',
  'user.disabled',
  'user.deleted',
  'api_key.created',
  'api_key.rotated',
  'api_key.revoked',
  'gateway.updated',
  'gateway.circuit_reset',
  'gateway.health_checked',
  'routing_rule.created',
  'routing_rule.updated',
  'routing_rule.deleted',
  'payment.created',
  'payment.captured',
  'payment.cancelled',
  'payment.synced',
  'payment.status_changed',
  'payment.velocity_threshold_reached',
  'refund.created',
  'chargeback.created',
  'chargeback.resolved',
  'webhook_endpoint.created',
  'webhook_endpoint.updated',
  'webhook_endpoint.deleted',
  'webhook_endpoint.test_sent',
  'webhook_delivery.replayed',
  'settlement.generated',
  /** Older entries only: manual acquirer syncs, reconciliation runs and discrepancies were removed. */
  'gateway.transactions_synced',
  'reconciliation.started',
  'discrepancy.updated',
  'discrepancy.injected',
];

const RESOURCE_LABELS: Record<ActivityResourceType, string> = {
  User: 'User',
  Merchant: 'Merchant',
  MerchantSettings: 'Merchant settings',
  MerchantRiskSettings: 'Velocity & monitoring',
  MerchantGatewayCredential: 'Acquirer credentials',
  ApiKey: 'API key',
  Gateway: 'Acquirer',
  RoutingRule: 'Routing rule',
  Payment: 'Payment',
  Refund: 'Refund',
  Chargeback: 'Chargeback',
  WebhookEndpoint: 'Webhook endpoint',
  WebhookDelivery: 'Webhook delivery',
  Settlement: 'Settlement',
  ReconciliationReport: 'Reconciliation report',
  Discrepancy: 'Discrepancy',
};

const ACTION_LABELS: Record<string, string> = {
  'auth.registered': 'Merchant registered',
  'auth.login': 'Signed in',
  'auth.login_failed': 'Sign-in failed',
  'auth.logout': 'Signed out',
  'auth.password_changed': 'Password changed',
  'webhook_endpoint.test_sent': 'Webhook test sent',
  'merchant.acquirers_updated': 'Merchant acquirers updated',
  'payment.status_changed': 'Payment closed by hand',
  'chargeback.created': 'Chargeback raised',
  'chargeback.resolved': 'Chargeback resolved',
};

/** "api_key.created" -> "API key created"; the UI says "acquirer" where the API says gateway. */
export function actionLabel(action: string): string {
  if (ACTION_LABELS[action]) {
    return ACTION_LABELS[action];
  }
  const words = action
    .split(/[._]/)
    .filter(Boolean)
    .map((word) => {
      const lower = word.toLowerCase();
      if (lower === 'api') {
        return 'API';
      }
      return lower === 'gateway' ? 'acquirer' : lower;
    })
    .join(' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}

export function resourceLabel(type: string | null | undefined): string {
  return type ? (RESOURCE_LABELS[type as ActivityResourceType] ?? type) : '-';
}

// ── Activity Type (category) and Status ────────────────────────────────────

export type ActivityCategory =
  | 'Create'
  | 'Update'
  | 'Delete'
  | 'Restore'
  | 'Approve'
  | 'Reject'
  | 'Role Assignment'
  | 'Password Reset'
  | 'Login'
  | 'Logout'
  | 'Export'
  | 'Failed Login'
  | 'Other';

export type FilterableCategory = Exclude<ActivityCategory, 'Other'>;

/** Options of the "Activity Type" filter, in display order. */
export const ACTIVITY_TYPES: readonly FilterableCategory[] = [
  'Create',
  'Update',
  'Delete',
  'Restore',
  'Approve',
  'Reject',
  'Role Assignment',
  'Password Reset',
  'Login',
  'Logout',
  'Export',
  'Failed Login',
];

/**
 * Activity Types the API records no action for yet (restore, approval, role assignment and export
 * are not PayFlow actions today). Picking one shows an empty list without calling the API; the
 * suffix rules in `activityCategory` file such actions here once the API starts emitting them.
 */
export const PLANNED_ACTIVITY_TYPES: readonly FilterableCategory[] = [
  'Restore',
  'Approve',
  'Reject',
  'Role Assignment',
  'Export',
];

export type ActivityStatus = 'Success' | 'Failure';
export const ACTIVITY_STATUSES: readonly ActivityStatus[] = ['Success', 'Failure'];

const FIXED_CATEGORIES: Record<string, FilterableCategory> = {
  'auth.login': 'Login',
  'auth.logout': 'Logout',
  'auth.login_failed': 'Failed Login',
  'auth.password_changed': 'Password Reset',
  'auth.registered': 'Create',
  'user.disabled': 'Delete',
};

/** The Activity Type a PayFlow action belongs to ('Other' when none fits). */
export function activityCategory(action: string): ActivityCategory {
  const fixed = FIXED_CATEGORIES[action];
  if (fixed) {
    return fixed;
  }
  if (action.endsWith('.created')) {
    return 'Create';
  }
  if (/[._]updated$/.test(action) || action.endsWith('status_changed')) {
    return 'Update';
  }
  if (action.endsWith('.deleted') || action.endsWith('_removed')) {
    return 'Delete';
  }
  if (action.endsWith('.restored')) {
    return 'Restore';
  }
  if (action.endsWith('.approved')) {
    return 'Approve';
  }
  if (action.endsWith('.rejected')) {
    return 'Reject';
  }
  if (action.endsWith('role_assigned') || action.endsWith('role_changed')) {
    return 'Role Assignment';
  }
  if (action.endsWith('.exported')) {
    return 'Export';
  }
  return 'Other';
}

/** Actions of each Activity Type, as sent in the `action` filter. */
export const CATEGORY_ACTIONS: Record<FilterableCategory, readonly string[]> =
  ACTIVITY_TYPES.reduce(
    (all, category) => ({
      ...all,
      [category]: ACTIVITY_ACTIONS.filter((action) => activityCategory(action) === category),
    }),
    {} as Record<FilterableCategory, readonly string[]>,
  );

/** The API has no status: a failed sign-in is the only failure it records. */
export function activityStatus(action: string): ActivityStatus {
  return action === 'auth.login_failed' ? 'Failure' : 'Success';
}

/**
 * `action` filter for the Status and Activity Type selects: undefined = no filter, [] = the
 * combination matches nothing (do not call the API).
 */
export function actionsForFilters(
  status: ActivityStatus | null,
  category: FilterableCategory | null,
): string[] | undefined {
  if (!status && !category) {
    return undefined;
  }
  return ACTIVITY_ACTIONS.filter(
    (action) =>
      (!status || activityStatus(action) === status) &&
      (!category || activityCategory(action) === category),
  );
}

// ── Field-level changes ────────────────────────────────────────────────────

export interface ChangeRow {
  field: string;
  previous: string;
  updated: string;
  changed: boolean;
}

export const NO_CHANGES_ROW: ChangeRow = {
  field: 'No field-level changes recorded',
  previous: '-',
  updated: '-',
  changed: false,
};

function isPlainObject(value: unknown): value is { [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Flattens JSON to dotted paths: `{ routing: { maxAttempts: 3 } }` -> `routing.maxAttempts: 3`.
 * Arrays and scalars are leaves; an empty object is kept as a leaf; a scalar root is `value`.
 */
export function flattenJson(value: JsonValue | undefined, prefix = ''): Map<string, JsonValue> {
  const out = new Map<string, JsonValue>();
  if (value === undefined) {
    return out;
  }
  if (!isPlainObject(value)) {
    out.set(prefix || 'value', value);
    return out;
  }
  const keys = Object.keys(value);
  if (!keys.length && prefix) {
    out.set(prefix, value);
    return out;
  }
  for (const key of keys) {
    const path = prefix ? `${prefix}.${key}` : key;
    const child = value[key];
    if (isPlainObject(child) && Object.keys(child).length) {
      flattenJson(child, path).forEach((leaf, leafPath) => out.set(leafPath, leaf));
    } else {
      out.set(path, child);
    }
  }
  return out;
}

/** Display text of a changed value: '-' when absent, JSON for arrays and objects. */
export function formatChangeValue(value: JsonValue | undefined): string {
  if (value === undefined) {
    return '-';
  }
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'string') {
    return value;
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * Field | Previous Value | Updated Value rows of an entry: the flattened before / after
 * (changed rows flagged), else the metadata's changedFields, else one "no changes" row.
 */
export function buildChangeRows(entry: ActivityLog): ChangeRow[] {
  const before = entry.changes?.before ?? null;
  const after = entry.changes?.after ?? null;
  if (before !== null || after !== null) {
    const previous = before === null ? new Map<string, JsonValue>() : flattenJson(before);
    const next = after === null ? new Map<string, JsonValue>() : flattenJson(after);
    const fields = [...new Set([...previous.keys(), ...next.keys()])];
    const rows = fields.map((field) => {
      const oldText = formatChangeValue(previous.get(field));
      const newText = formatChangeValue(next.get(field));
      return { field, previous: oldText, updated: newText, changed: oldText !== newText };
    });
    if (rows.length) {
      return rows;
    }
  }
  const changedFields = entry.metadata?.['changedFields'];
  if (Array.isArray(changedFields)) {
    const names = changedFields.filter((name): name is string => typeof name === 'string');
    if (names.length) {
      return names.map((field) => ({ field, previous: '-', updated: '-', changed: true }));
    }
  }
  return [NO_CHANGES_ROW];
}

// ── Row display ────────────────────────────────────────────────────────────

/** 'Updated on' in the details modal: the shared display format with seconds. */
export const ACTIVITY_DATE_FORMAT = PRECISE_DATE_TIME_FORMAT;

export function actorName(entry: ActivityLog): string {
  const actor = entry.actor;
  if (actor?.email) {
    return actor.email;
  }
  return actor?.type === 'user' && actor.id ? actor.id : 'System';
}

export function actorRole(entry: ActivityLog): string {
  const role = entry.actor?.role;
  return role && role in ROLE_LABELS ? ROLE_LABELS[role as UserRole] : 'NA';
}

export function merchantLabel(merchantId: string | null, merchants: readonly Merchant[]): string {
  if (!merchantId) {
    return 'Platform';
  }
  return merchants.find((merchant) => merchant.id === merchantId)?.name ?? merchantId;
}

/**
 * Entries of a page that match the "User Role" filter. The API does not filter by role yet (it
 * ignores `actorRole`), so the loaded page is narrowed here; once it does, this keeps every row.
 */
export function filterByActorRole(
  entries: readonly ActivityLog[],
  role: UserRole | null | undefined,
): ActivityLog[] {
  return role ? entries.filter((entry) => entry.actor?.role === role) : [...entries];
}

// ── Query ──────────────────────────────────────────────────────────────────

export const ACTIVITY_PAGE_SIZE = 10;
export const ACTIVITY_PAGE_SIZE_OPTIONS: readonly number[] = [10, 25, 50, 100];

/** Filters of the page (date picker values are 'YYYY-MM-DD'). */
export interface ActivityFilters {
  from: string;
  to: string;
  status: ActivityStatus | null;
  category: FilterableCategory | null;
  merchantId: string | null;
  resourceType: string | null;
  actorId: string | null;
  q: string;
  resourceId: string | null;
  /** "User Role" filter (role of the actor). */
  actorRole?: UserRole | null;
}

export const EMPTY_ACTIVITY_FILTERS: ActivityFilters = {
  from: '',
  to: '',
  status: null,
  category: null,
  merchantId: null,
  resourceType: null,
  actorId: null,
  q: '',
  resourceId: null,
  actorRole: null,
};

/** `GET /core/activity-logs` query. */
export interface ActivityQuery {
  page: number;
  limit: number;
  sort: string;
  from?: string;
  to?: string;
  /** Sent comma separated. */
  action?: string[];
  resourceType?: string;
  resourceId?: string;
  actorId?: string;
  q?: string;
  merchantId?: string;
  /** Planned filter: the API ignores it until it filters by the actor's role. */
  actorRole?: UserRole;
}

/** Filters -> query; null when the Status / Activity Type combination cannot match anything. */
export function buildActivityQuery(
  filters: ActivityFilters,
  page: number,
  limit: number,
  sort: string,
  now: Date = new Date(),
): ActivityQuery | null {
  const action = actionsForFilters(filters.status, filters.category);
  if (action && !action.length) {
    return null;
  }
  const query: ActivityQuery = { page, limit, sort };
  const range = toApiRange(filters.from || null, filters.to || null, now);
  if (range) {
    query.from = range.from;
    query.to = range.to;
  }
  if (action) {
    query.action = action;
  }
  if (filters.resourceType) {
    query.resourceType = filters.resourceType;
  }
  if (filters.resourceId) {
    query.resourceId = filters.resourceId;
  }
  if (filters.actorId) {
    query.actorId = filters.actorId;
  }
  if (filters.merchantId) {
    query.merchantId = filters.merchantId;
  }
  if (filters.actorRole) {
    query.actorRole = filters.actorRole;
  }
  const q = filters.q.trim();
  if (q) {
    query.q = q.slice(0, 100);
  }
  return query;
}

/**
 * Masters > Activity Logs (CONTRACT 13.5): who changed what, when. The Merchant filter is sent
 * as `?merchantId=`; the top-bar scope is skipped so the page decides.
 */
@Injectable({ providedIn: 'root' })
export class ActivityListService {
  private readonly api = inject(ApiService);

  list(query: ActivityQuery): Observable<ApiResponse<ActivityLog[]>> {
    return this.api.get<ActivityLog[]>('activity-logs', query, { skipMerchantScope: true });
  }

  get(id: string): Observable<ActivityLog> {
    return this.api
      .get<ActivityLog>(`activity-logs/${encodeURIComponent(id)}`, null, {
        skipMerchantScope: true,
      })
      .pipe(toData());
  }

  /** "Creator" filter: the staff users (actorId). Empty when the list cannot be loaded. */
  creatorOptions(): Observable<SelectOption[]> {
    return this.api
      .get<User[]>(
        'users',
        { role: STAFF_ROLES, limit: 100, sort: 'name' },
        { skipMerchantScope: true, skipErrorToast: true },
      )
      .pipe(
        map((response) =>
          (response.data ?? []).map((user) => ({
            value: user.id,
            label: user.name ? `${user.name} (${user.email})` : user.email,
          })),
        ),
        catchError(() => of<SelectOption[]>([])),
      );
  }

  /** "User Role" filter options. */
  roleOptions(): SelectOption<UserRole>[] {
    return USER_ROLES.map((role) => ({ value: role, label: ROLE_LABELS[role] }));
  }

  statusOptions(): SelectOption<ActivityStatus>[] {
    return ACTIVITY_STATUSES.map((status) => ({ value: status, label: status }));
  }

  activityTypeOptions(): SelectOption<FilterableCategory>[] {
    return ACTIVITY_TYPES.map((category) => ({ value: category, label: category }));
  }

  moduleOptions(): SelectOption[] {
    return ACTIVITY_RESOURCE_TYPES.map((type) => ({ value: type, label: resourceLabel(type) }));
  }

  /** Extras under the change table of the "View Details" modal. */
  detailItems(entry: ActivityLog): PfListItem[] {
    return [
      { label: 'Activity ID', value: entry.id, type: 'code', copyable: true },
      { label: 'Action', value: entry.action, type: 'code' },
      { label: 'Resource ID', value: entry.resourceId, type: 'code', copyable: !!entry.resourceId },
      { label: 'Request ID', value: entry.requestId, type: 'code', copyable: !!entry.requestId },
      { label: 'IP address', value: entry.ip },
      { label: 'User agent', value: entry.userAgent, fullWidth: true },
    ];
  }

  formatUpdatedOn(value: string | null | undefined): string {
    return formatDateTime(value, ACTIVITY_DATE_FORMAT);
  }
}
