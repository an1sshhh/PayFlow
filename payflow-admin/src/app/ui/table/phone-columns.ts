import { BreakpointObserver } from '@angular/cdk/layout';
import { Signal, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { TableColumn } from './table.types';

/** True where pf-table shows rows as list items. Call it in a field initializer. */
export function injectPhone(): Signal<boolean> {
  return toSignal(inject(BreakpointObserver).observe('(max-width: 767.98px)').pipe(map(state => state.matches)), { initialValue: false });
}

/**
 * The columns for a phone: the date in short on the second line of an item, and in full behind the
 * chevron. Rows need the date under `<key>_short` as well, because a table tells columns apart by key.
 */
export function shortDateColumns(columns: TableColumn[], key: string): TableColumn[] {
  return columns.flatMap(column =>
    column.key === key
      ? [{ ...column, key: `${key}_short`, filterFormat: 'dd MMM, HH:mm', card: 'summary' as const }, { ...column, card: 'detail' as const }]
      : [column],
  );
}
