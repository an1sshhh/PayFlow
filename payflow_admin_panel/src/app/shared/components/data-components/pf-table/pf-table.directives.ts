import { Directive, TemplateRef, inject, input } from '@angular/core';

/** Context of a custom cell template. */
export interface PfTableCellContext<T> {
  $implicit: T;
  value: unknown;
  index: number;
}

/** Context of the expanded-row template. */
export interface PfTableExpandContext<T> {
  $implicit: T;
  index: number;
}

/**
 * Custom rendering of one column. Pass the rows with `pfTableCellOf` so the template is typed.
 *
 *   <pf-table [columns]="columns" [data]="payments()">
 *     <ng-template pfTableCell="amount" [pfTableCellOf]="payments()" let-row>
 *       {{ row.amount | pfMoney: row.currency }} <small>{{ row.method }}</small>
 *     </ng-template>
 *   </pf-table>
 */
@Directive({ selector: 'ng-template[pfTableCell]', standalone: true })
export class PfTableCellDirective<T extends object = object> {
  /** `key` of the column this template renders. */
  readonly key = input.required<string>({ alias: 'pfTableCell' });
  /** Only used to type the template context. */
  readonly rows = input<readonly T[] | null | undefined>(undefined, { alias: 'pfTableCellOf' });
  readonly template = inject<TemplateRef<PfTableCellContext<T>>>(TemplateRef);

  static ngTemplateContextGuard<T extends object>(
    _directive: PfTableCellDirective<T>,
    context: unknown,
  ): context is PfTableCellContext<T> {
    return true;
  }
}

/**
 * Content of an expanded row (with `[expandable]="true"` on pf-table).
 *
 *   <ng-template pfTableExpand [pfTableExpandOf]="payments()" let-row>
 *     <pf-list-view [items]="detailsOf(row)"></pf-list-view>
 *   </ng-template>
 */
@Directive({ selector: 'ng-template[pfTableExpand]', standalone: true })
export class PfTableExpandDirective<T extends object = object> {
  readonly rows = input<readonly T[] | null | undefined>(undefined, { alias: 'pfTableExpandOf' });
  readonly template = inject<TemplateRef<PfTableExpandContext<T>>>(TemplateRef);

  static ngTemplateContextGuard<T extends object>(
    _directive: PfTableExpandDirective<T>,
    context: unknown,
  ): context is PfTableExpandContext<T> {
    return true;
  }
}
