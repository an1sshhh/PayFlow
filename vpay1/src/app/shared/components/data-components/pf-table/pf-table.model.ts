import { BadgeDomain, BadgeTone } from '../../ui-components/pf-badge/pf-badge.mapping';
import { IconName } from '../../ui-components/pf-icon/pf-icon.registry';

export type PfTableColumnType =
  'text' | 'badge' | 'date' | 'money' | 'number' | 'percent' | 'code' | 'action';

/** Column configuration of pf-table. `T` is the row type. */
export interface PfTableColumn<T> {
  /** Property path in the row, dotted for nested values (`customer.email`). Also the template key. */
  key: string;
  label: string;
  /** Default `text`. `action` renders the row actions in this column. */
  type?: PfTableColumnType;
  /** badge: status domain used for the palette (pf-badge.mapping.ts). */
  badgeDomain?: BadgeDomain;
  /** badge: explicit status -> tone mapping; wins over `badgeDomain`. */
  badgeMapping?: Partial<Record<string, BadgeTone>>;
  /** money: path of the currency in the row (default `currency`). */
  currencyKey?: string;
  /** money: fixed currency when the row has none. */
  currency?: string;
  /** date: `datetime` (default), `date`, `precise`, `relative` or an Angular date format. */
  dateFormat?: string;
  /** Secondary line under the value (path in the row), e.g. the order id under the payment id. */
  subKey?: string;
  /** Custom text; wins over the type formatting (not used for badge / action). */
  format?: (row: T) => string;
  /** Router link of the cell text. */
  link?: (row: T) => string | readonly (string | number)[] | null;
  /** Adds a copy button after the value (ids). */
  copyable?: boolean;
  width?: string;
  /**
   * Pins the column to the left while the table scrolls sideways (desktop only). Give it a px
   * `width`; pinned columns come first and are not combined with `expandable`.
   */
  sticky?: boolean;
  align?: 'left' | 'right' | 'center';
  sortable?: boolean;
  /** Field sent in `sort` when it differs from `key`. */
  sortKey?: string;
  /** Hide on small screens: `mobile` = hidden below 768px, `tablet` = hidden below 992px. */
  hideOn?: 'mobile' | 'tablet';
  /** Text for null / undefined / '' (default `-`). */
  emptyText?: string;
  /**
   * Monospace value (ids, references). Default true for `code`. Only the value is mono; the
   * `subKey` line stays in the body font unless `subMono` is set.
   */
  mono?: boolean;
  /** Monospace `subKey` line too (when the secondary line is itself an id). Default false. */
  subMono?: boolean;
}

/** Row action shown in the action column (inline buttons for 1-2 actions, a menu above). */
export interface PfTableAction<T> {
  id: string;
  label: string;
  icon?: IconName;
  /** `warning` for destructive actions (revoke, delete). */
  tone?: 'default' | 'warning';
  hidden?: (row: T) => boolean;
  disabled?: (row: T) => boolean;
  /**
   * Shows a spinner on this action for the row (e.g. while its detail loads). A loading action
   * is not clickable; the other rows keep working.
   */
  loading?: (row: T) => boolean;
}

export interface PfTableActionEvent<T> {
  action: string;
  row: T;
}
