import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, TemplateRef, contentChild, input } from '@angular/core';

export interface PfDescriptionItem {
  label: string;
  value?: string | number | boolean | null;
  /** Lets a template tell items apart. */
  key?: string;
  /** Takes the whole row, for an address or a message. */
  wide?: boolean;
}

/**
 * Facts as a grid of small labels over values. Empty values show a dash.
 *
 *   <pf-description-list [items]="[{ label: 'Order ID', value: order.id }, ...]" />
 *
 * To show some values as a badge or a link, put one template inside; it draws every value:
 *
 *   <pf-description-list [items]="items">
 *     <ng-template let-item>
 *       @if (item.key === 'status') { <pf-badge ... /> } @else { {{ item.value }} }
 *     </ng-template>
 *   </pf-description-list>
 */
@Component({
  selector: 'pf-description-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  template: `
    <dl [style.--columns]="columns()">
      @for (item of items(); track $index) {
        <div [class.wide]="item.wide">
          <dt>{{ item.label }}</dt>
          <dd>
            @if (isBlank(item)) {
              <span class="blank">–</span>
            } @else if (template(); as custom) {
              <ng-container [ngTemplateOutlet]="custom" [ngTemplateOutletContext]="{ $implicit: item }" />
            } @else {
              {{ item.value }}
            }
          </dd>
        </div>
      }
    </dl>
  `,
  styleUrl: './description-list.component.scss',
})
export class PfDescriptionListComponent {
  readonly items = input<PfDescriptionItem[]>([]);
  /** At most this many beside each other; fewer where there is no room. */
  readonly columns = input<number>(3);

  protected readonly template = contentChild(TemplateRef);

  protected isBlank(item: PfDescriptionItem): boolean {
    return item.value === null || item.value === undefined || item.value === '';
  }
}
