import { humanize } from '../../../utils/object.util';
import { IconName } from '../pf-icon/pf-icon.registry';

/**
 * Status -> palette mapping of the panel. Red is never used: a failed state is dark navy with
 * an "x" icon, something that needs attention is amber, a positive state is green, work in
 * progress is blue.
 */
export type BadgeTone = 'success' | 'primary' | 'info' | 'warning' | 'navy' | 'neutral';

export type BadgeDomain =
  | 'payment'
  | 'refund'
  | 'attempt'
  | 'webhook-delivery'
  | 'webhook-endpoint'
  | 'inbound-event'
  | 'gateway-health'
  | 'circuit'
  | 'settlement'
  | 'reconciliation'
  | 'discrepancy'
  | 'severity'
  | 'merchant'
  | 'user'
  | 'api-key'
  | 'role'
  | 'job'
  | 'enabled'
  | 'acquirer'
  | 'acquirer-sync';

export interface BadgeStyle {
  tone: BadgeTone;
  icon: IconName | null;
}

const S = (tone: BadgeTone, icon: IconName | null = null): BadgeStyle => ({ tone, icon });

const SUCCESS = S('success', 'check-circle');
const FAILED = S('navy', 'x-circle');
const PENDING = S('info', 'clock');
const WORKING = S('primary', 'loader');
const ATTENTION = S('warning', 'alert-triangle');
const MUTED = S('neutral');

export const BADGE_STYLES: Record<BadgeDomain, Record<string, BadgeStyle>> = {
  payment: {
    CREATED: MUTED,
    PENDING,
    AUTHORIZED: S('primary', 'lock'),
    CAPTURED: SUCCESS,
    FAILED,
    CANCELLED: S('neutral', 'close'),
    PARTIALLY_REFUNDED: S('info', 'refund'),
    REFUNDED: S('neutral', 'refund'),
  },
  refund: { PENDING, PROCESSED: SUCCESS, FAILED },
  attempt: {
    INITIATED: MUTED,
    SUCCESS,
    FAILED,
    PENDING,
    TIMEOUT: S('warning', 'clock'),
    VOIDED: MUTED,
  },
  'webhook-delivery': {
    PENDING,
    DELIVERING: WORKING,
    SUCCEEDED: SUCCESS,
    RETRYING: S('warning', 'refresh'),
    FAILED,
  },
  'webhook-endpoint': { ENABLED: SUCCESS, DISABLED: S('neutral', 'pause') },
  'inbound-event': { RECEIVED: PENDING, PROCESSED: SUCCESS, IGNORED: MUTED, FAILED },
  'gateway-health': { UP: SUCCESS, DEGRADED: ATTENTION, DOWN: S('navy', 'alert-circle') },
  circuit: { CLOSED: SUCCESS, HALF_OPEN: ATTENTION, OPEN: S('navy', 'zap') },
  settlement: { GENERATED: PENDING, POSTED: SUCCESS },
  reconciliation: { QUEUED: PENDING, RUNNING: WORKING, COMPLETED: SUCCESS, FAILED },
  discrepancy: { OPEN: ATTENTION, RESOLVED: SUCCESS, IGNORED: MUTED },
  severity: { LOW: MUTED, MEDIUM: S('warning'), HIGH: S('navy', 'alert-triangle') },
  merchant: { ACTIVE: SUCCESS, SUSPENDED: S('warning', 'pause') },
  user: { ACTIVE: SUCCESS, DISABLED: MUTED },
  'api-key': { ACTIVE: SUCCESS, REVOKED: MUTED, EXPIRED: MUTED },
  role: {
    admin: S('navy', 'shield'),
    owner: S('primary'),
    developer: S('info', 'code'),
    analyst: MUTED,
  },
  job: { QUEUED: PENDING, ACTIVE: WORKING, COMPLETED: SUCCESS, DEAD: FAILED },
  enabled: { true: SUCCESS, false: MUTED, ENABLED: SUCCESS, DISABLED: MUTED },
  /** Credentials of an acquirer on the API server (keys from `gateway.configuration`). */
  acquirer: {
    CONFIGURED: S('success', 'key'),
    NOT_CONFIGURED: ATTENTION,
    REFUSED: S('navy', 'lock'),
  },
  'acquirer-sync': { SYNCED: SUCCESS, SKIPPED: MUTED, FAILED },
};

/** Labels that read better than the humanized value. */
const LABEL_OVERRIDES: Record<string, string> = {
  HALF_OPEN: 'Half open',
  UP: 'Up',
  DOWN: 'Down',
  admin: 'Admin',
  true: 'Enabled',
  false: 'Disabled',
};

/**
 * Style of a status. Without a domain (or for an unknown value) every domain is searched;
 * an unknown value is neutral.
 */
export function resolveBadgeStyle(
  status: string | boolean | null | undefined,
  domain?: BadgeDomain | null,
): BadgeStyle {
  const key = String(status ?? '');
  if (domain) {
    const style = BADGE_STYLES[domain]?.[key];
    if (style) {
      return style;
    }
  }
  for (const styles of Object.values(BADGE_STYLES)) {
    if (styles[key]) {
      return styles[key];
    }
  }
  return MUTED;
}

export function badgeLabel(status: string | boolean | null | undefined): string {
  const key = String(status ?? '');
  if (!key) {
    return '-';
  }
  return LABEL_OVERRIDES[key] ?? humanize(key);
}
