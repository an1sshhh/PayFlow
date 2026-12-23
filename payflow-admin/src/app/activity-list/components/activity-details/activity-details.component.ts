import { Component, computed, inject, input, model, output } from '@angular/core';

import {
  PfBadgeComponent,
  PfButtonComponent,
  PfListViewComponent,
  PfModalComponent,
  PfTableCellDirective,
  PfTableColumn,
  PfTableComponent,
} from '../../../shared/components';
import { ActivityLog } from '../../../shared/models';
import { UserService } from '../../../shared/services';
import {
  ActivityListService,
  ChangeRow,
  NO_CHANGES_ROW,
  actionLabel,
  activityCategory,
  activityStatus,
  actorName,
  actorRole,
  buildChangeRows,
  merchantLabel,
  resourceLabel,
} from '../../activity-list.service';
import { categoryTone, statusTone } from '../../activity-list.tones';

interface MetaItem {
  label: string;
  value: string;
  /** An ID shown after the value in the mono ID style (Module: the resource ID). */
  id?: string;
}

/** "View Details" modal: who / what / when of one entry and its field-level changes. */
@Component({
  selector: 'app-activity-details',
  standalone: true,
  imports: [
    PfBadgeComponent,
    PfButtonComponent,
    PfListViewComponent,
    PfModalComponent,
    PfTableCellDirective,
    PfTableComponent,
  ],
  templateUrl: './activity-details.component.html',
  styleUrls: ['./activity-details.component.scss'],
})
export class ActivityDetailsComponent {
  private readonly service = inject(ActivityListService);
  private readonly userService = inject(UserService);

  readonly open = model<boolean>(false);
  readonly entry = input<ActivityLog | null>(null);
  /** "Show all activity for this resource": filter the list by the entry's resource ID. */
  readonly showResource = output<ActivityLog>();

  protected readonly category = computed(() => {
    const entry = this.entry();
    return entry ? activityCategory(entry.action) : 'Other';
  });
  protected readonly status = computed(() => {
    const entry = this.entry();
    return entry ? activityStatus(entry.action) : 'Success';
  });
  protected readonly categoryTone = computed(() => categoryTone(this.category()));
  protected readonly statusTone = computed(() => statusTone(this.status()));

  protected readonly meta = computed<MetaItem[]>(() => {
    const entry = this.entry();
    if (!entry) {
      return [];
    }
    const module = resourceLabel(entry.resourceType);
    return [
      { label: 'User', value: actorName(entry) },
      { label: 'Role', value: actorRole(entry) },
      { label: 'Merchant', value: merchantLabel(entry.merchantId, this.userService.merchants()) },
      { label: 'Module', value: module, id: entry.resourceId ?? undefined },
      { label: 'Activity type', value: actionLabel(entry.action) },
      { label: 'Status', value: this.status() },
      { label: 'Updated on', value: this.service.formatUpdatedOn(entry.createdAt) },
    ];
  });

  /** No recorded change shows the table's own empty state, not a placeholder data row. */
  protected readonly rows = computed<ChangeRow[]>(() => {
    const entry = this.entry();
    return entry ? buildChangeRows(entry).filter((row) => row !== NO_CHANGES_ROW) : [];
  });
  protected readonly columns: PfTableColumn<ChangeRow>[] = [
    { key: 'field', label: 'Field', width: '30%' },
    { key: 'previous', label: 'Previous value' },
    { key: 'updated', label: 'Updated value' },
  ];
  protected readonly extras = computed(() => {
    const entry = this.entry();
    return entry ? this.service.detailItems(entry) : [];
  });

  protected onShowResource(): void {
    const entry = this.entry();
    if (entry?.resourceId) {
      this.showResource.emit(entry);
      this.open.set(false);
    }
  }
}
