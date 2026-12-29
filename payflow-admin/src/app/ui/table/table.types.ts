import { signal } from '@angular/core';

export interface TableColumn {
  key: string;
  label: string;
  width?: string;
  /** Angular date format, for `type: 'date'`. */
  filterFormat?: string;
  type?: 'text' | 'number' | 'date' | 'badge' | 'action' | 'img';
  /** Dotted path of a second, quieter line under the value. */
  descp_key?: string;
  descp_type?: 'text' | 'number' | 'date' | 'badge' | 'action';
  descp_filterFormat?: string;
  /** Cell value to tone name, see `badgeTone`. */
  badgeMapping?: {
    colors: Record<string, string>;
  };
  /** Keeps the column in view while the rest scrolls sideways. Sticky columns must be
   * contiguous from the start of `columns` and have a pixel `width`. */
  sticky?: boolean;
  /** Quiet figure beside the heading, such as the column's total: "Orders (1,182)". */
  total?: string;
  /** Dotted path of the change against the previous period, shown as a small tag beside the value.
   * A number is a percentage. */
  change_key?: string;
  /** The favourable direction of that change; `up` unless set. */
  change_good?: 'up' | 'down' | 'none';
  /** Where the column goes on a phone, where a row is a two-line item: `title` is the main value,
   * `summary` joins the second line (three at most), `detail` waits behind the chevron. Left out, the first text
   * column is the title and up to two more (a figure and a date first) are on the second line. */
  card?: 'title' | 'summary' | 'detail';
  /** `strong` for the value people look for first, `quiet` for what only identifies the row. */
  emphasis?: 'strong' | 'quiet';
}

export interface TableRow {
  id: string | number;
  [key: string]: any;
  expandedData?: Record<string, any>;
  expandedList?: Record<string, any>[];
}

export interface ActionOption {
  label: string;
  route?: string;
  binding?: string[];
  icon?: string;
  /** A boolean applies to every row; a function is asked for each row. */
  disabled?: boolean | ((row: TableRow) => boolean);
}

/** A Set that templates can track, because pages clear the selection from outside the table. */
export class ReactiveSet<T> extends Set<T> {
  private readonly version = signal(0);

  override has(value: T): boolean {
    this.version();
    return super.has(value);
  }

  override add(value: T): this {
    if (!super.has(value)) {
      super.add(value);
      this.version.update(v => v + 1);
    }
    return this;
  }

  override delete(value: T): boolean {
    const deleted = super.delete(value);
    if (deleted) this.version.update(v => v + 1);
    return deleted;
  }

  override clear(): void {
    if (!super.size) return;
    super.clear();
    this.version.update(v => v + 1);
  }
}
