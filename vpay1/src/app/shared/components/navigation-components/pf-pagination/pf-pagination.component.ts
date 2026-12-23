import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import {
  PAGE_SIZE_OPTIONS,
  PageChangeEvent,
  Pagination,
  SelectOption,
} from '../../../models/common.model';
import { formatNumber } from '../../../utils/money.util';
import { uniqueId } from '../../../utils/object.util';
import {
  PfSelectComponent,
  PfSelectValue,
} from '../../forms-components/pf-select/pf-select.component';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';

type PageSlot = number | 'gap-start' | 'gap-end';

/**
 * Paginator driven by the API's `pagination` block.
 *
 *   <div class="pagination-wrapper">
 *     <pf-pagination [pagination]="pagination()" (pageChange)="onPage($event)"></pf-pagination>
 *   </div>
 *
 * Changing the page size emits `{ page: 1, limit }`. pf-table renders one itself when it is
 * given `[pagination]`.
 */
@Component({
  selector: 'pf-pagination',
  standalone: true,
  imports: [PfIconComponent, PfSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-pagination.component.html',
  styleUrls: ['./pf-pagination.component.scss'],
})
export class PfPaginationComponent {
  readonly pagination = input<Pagination | null>(null);
  readonly pageSizeOptions = input<readonly number[]>(PAGE_SIZE_OPTIONS);
  readonly showPageSize = input<boolean>(true);
  readonly showSummary = input<boolean>(true);
  readonly disabled = input<boolean>(false);

  readonly pageChange = output<PageChangeEvent>();

  /** Id of the page-size select, named by a visually hidden label. */
  protected readonly sizeFieldId = uniqueId('pf-page-size');

  protected readonly current = computed(() => this.pagination()?.currentPage ?? 1);
  protected readonly totalPages = computed(() => Math.max(1, this.pagination()?.totalPages ?? 1));
  protected readonly limit = computed(
    () => this.pagination()?.limit ?? this.pageSizeOptions()[0] ?? 20,
  );
  protected readonly sizeOptions = computed<SelectOption<PfSelectValue>[]>(() =>
    this.pageSizeOptions().map((size) => ({ value: size, label: `${size} / page` })),
  );

  protected readonly summary = computed(() => {
    const pagination = this.pagination();
    if (!pagination || pagination.totalItems === 0) {
      return 'No results';
    }
    const start = (pagination.currentPage - 1) * pagination.limit + 1;
    const end = Math.min(pagination.totalItems, pagination.currentPage * pagination.limit);
    return `${formatNumber(start)}-${formatNumber(end)} of ${formatNumber(pagination.totalItems)}`;
  });

  /** Windowed page list: 1 ... 4 5 6 ... 20 */
  protected readonly slots = computed<PageSlot[]>(() => {
    const total = this.totalPages();
    const current = Math.min(this.current(), total);
    if (total <= 7) {
      return Array.from({ length: total }, (_, index) => index + 1);
    }
    const slots: PageSlot[] = [1];
    const start = Math.max(2, current - 1);
    const end = Math.min(total - 1, current + 1);
    if (start > 2) {
      slots.push('gap-start');
    }
    for (let page = start; page <= end; page += 1) {
      slots.push(page);
    }
    if (end < total - 1) {
      slots.push('gap-end');
    }
    slots.push(total);
    return slots;
  });

  protected isPage(slot: PageSlot): slot is number {
    return typeof slot === 'number';
  }

  protected go(page: number): void {
    if (this.disabled() || page < 1 || page > this.totalPages() || page === this.current()) {
      return;
    }
    this.pageChange.emit({ page, limit: this.limit() });
  }

  protected changeSize(value: PfSelectValue): void {
    const limit = Number(value);
    if (Number.isInteger(limit) && limit > 0 && limit !== this.limit()) {
      this.pageChange.emit({ page: 1, limit });
    }
  }
}
