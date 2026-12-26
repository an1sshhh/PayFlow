import {
  Component,
  Input,
  OnInit,
  OnDestroy,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  CUSTOM_ELEMENTS_SCHEMA,
  input,
  output
} from '@angular/core';

import { FormsModule } from '@angular/forms';
import { Subject } from 'rxjs';

export interface VmsTimelineItem {
  id: string | number;
  title: string;
  description?: string;
  date: Date | string;
  icon?: string;
  color?: string;
  status?: 'pending' | 'in-progress' | 'completed' | 'cancelled' | 'warning';
  metadata?: { [key: string]: any };
  actions?: VmsTimelineAction[];
  children?: VmsTimelineItem[];
  type?: 'milestone' | 'event' | 'task' | 'note';
  collapsed?: boolean;
}

export interface VmsTimelineAction {
  label: string;
  icon?: string;
  action: string;
  disabled?: boolean;
}

export interface VmsTimelineConfig {
  layout?: 'vertical' | 'horizontal';
  position?: 'left' | 'right' | 'center' | 'alternate';
  showDates?: boolean;
  showIcons?: boolean;
  showConnectors?: boolean;
  groupByDate?: boolean;
  sortOrder?: 'asc' | 'desc';
  dateFormat?: string;
  theme?: 'default' | 'modern' | 'minimal';
  interactive?: boolean;
  allowCollapse?: boolean;
}

export interface VmsTimelineClickEvent {
  item: VmsTimelineItem;
  action?: string;
  originalEvent?: Event;
}

@Component({
  selector: 'vms-timeline',
  standalone: true,
  imports: [FormsModule],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="vms-timeline"
      [class.vms-timeline--horizontal]="config.layout === 'horizontal'"
      [class.vms-timeline--vertical]="config.layout === 'vertical'"
      [class.vms-timeline--left]="config.position === 'left'"
      [class.vms-timeline--right]="config.position === 'right'"
      [class.vms-timeline--center]="config.position === 'center'"
      [class.vms-timeline--alternate]="config.position === 'alternate'"
      [class.vms-timeline--modern]="config.theme === 'modern'"
      [class.vms-timeline--minimal]="config.theme === 'minimal'"
      [class.vms-timeline--interactive]="config.interactive"
      role="list"
      [attr.aria-label]="'Timeline with ' + processedItems.length + ' items'"
      >
      <!-- Loading State -->
      @if (loading()) {
        <div
          class="vms-timeline__loading"
          role="status"
          [attr.aria-label]="'Loading timeline'"
          >
          <div class="vms-timeline__loading-spinner"></div>
          <span>Loading timeline...</span>
        </div>
      }
    
      <!-- Empty State -->
      @if (!loading() && (!processedItems || processedItems.length === 0)) {
        <div
          class="vms-timeline__empty"
          role="status"
          >
          <div class="vms-timeline__empty-icon">📅</div>
          <div class="vms-timeline__empty-title">No timeline items</div>
          <div class="vms-timeline__empty-subtitle">There are no events to display at this time</div>
        </div>
      }
    
      <!-- Timeline Items -->
      @if (!loading() && processedItems && processedItems.length > 0) {
        <div
          class="vms-timeline__container"
          >
          @for (group of processedItems; track trackByGroup(groupIndex, group); let groupIndex = $index) {
            <!-- Date Group Header -->
            @if (config.groupByDate && group.isGroup) {
              <div
                class="vms-timeline__date-group"
                role="group"
                [attr.aria-label]="'Events for ' + group.dateLabel"
                >
                <div class="vms-timeline__date-group-header">
                  <h3 class="vms-timeline__date-group-title">{{ group.dateLabel }}</h3>
                  <span class="vms-timeline__date-group-count">{{ group.items?.length }} {{ group.items?.length === 1 ? 'item' : 'items' }}</span>
                </div>
              </div>
            }
            <!-- Individual Timeline Items -->
            @for (item of (group.isGroup ? group.items : [group]); track trackByItem(itemIndex, item); let itemIndex = $index) {
              <div
                class="vms-timeline__item"
                [class.vms-timeline__item--pending]="item.status === 'pending'"
                [class.vms-timeline__item--in-progress]="item.status === 'in-progress'"
                [class.vms-timeline__item--completed]="item.status === 'completed'"
                [class.vms-timeline__item--cancelled]="item.status === 'cancelled'"
                [class.vms-timeline__item--warning]="item.status === 'warning'"
                [class.vms-timeline__item--milestone]="item.type === 'milestone'"
                [class.vms-timeline__item--event]="item.type === 'event'"
                [class.vms-timeline__item--task]="item.type === 'task'"
                [class.vms-timeline__item--note]="item.type === 'note'"
                [class.vms-timeline__item--interactive]="config.interactive"
                [class.vms-timeline__item--alternate-left]="config.position === 'alternate' && itemIndex % 2 === 0"
                [class.vms-timeline__item--alternate-right]="config.position === 'alternate' && itemIndex % 2 === 1"
                role="listitem"
                [attr.tabindex]="config.interactive ? 0 : -1"
                [attr.aria-describedby]="'timeline-item-' + item.id"
                (click)="onItemClick(item, $event)"
                (keydown)="onItemKeyDown(item, $event)"
                >
                <!-- Timeline Connector Line -->
                @if (config.showConnectors && itemIndex < (group.isGroup ? group.items?.length : processedItems.length) - 1) {
                  <div
                    class="vms-timeline__connector"
                    [class.vms-timeline__connector--horizontal]="config.layout === 'horizontal'"
                    aria-hidden="true"
                  ></div>
                }
                <!-- Timeline Point/Icon -->
                <div
                  class="vms-timeline__point"
                  [style.background-color]="getItemColor(item)"
                  [attr.aria-label]="getPointAriaLabel(item)"
                  >
                  @if (config.showIcons && item.icon) {
                    <i
                      class="vms-timeline__point-icon"
                      [class]="item.icon"
                      aria-hidden="true"
                    ></i>
                  }
                  @if (config.showIcons && !item.icon) {
                    <div
                      class="vms-timeline__point-default"
                      [attr.data-status]="item.status"
                      >
                      {{ getDefaultIcon(item) }}
                    </div>
                  }
                </div>
                <!-- Content Container -->
                <div class="vms-timeline__content">
                  <!-- Date Badge -->
                  @if (config.showDates && !config.groupByDate) {
                    <div
                      class="vms-timeline__date"
                      >
                      <time [attr.datetime]="formatDateISO(item.date)">
                        {{ formatDate(item.date) }}
                      </time>
                    </div>
                  }
                  <!-- Main Content -->
                  <div
                    class="vms-timeline__card"
                    [id]="'timeline-item-' + item.id"
                    >
                    <!-- Header -->
                    <div class="vms-timeline__header">
                      <h4 class="vms-timeline__title">{{ item.title }}</h4>
                      <div class="vms-timeline__meta">
                        @if (item.status) {
                          <span
                            class="vms-timeline__status"
                            [class.vms-timeline__status--pending]="item.status === 'pending'"
                            [class.vms-timeline__status--in-progress]="item.status === 'in-progress'"
                            [class.vms-timeline__status--completed]="item.status === 'completed'"
                            [class.vms-timeline__status--cancelled]="item.status === 'cancelled'"
                            [class.vms-timeline__status--warning]="item.status === 'warning'"
                            [attr.aria-label]="'Status: ' + item.status"
                            >
                            {{ formatStatus(item.status) }}
                          </span>
                        }
                        @if (item.type) {
                          <span
                            class="vms-timeline__type"
                            [attr.aria-label]="'Type: ' + item.type"
                            >
                            {{ formatType(item.type) }}
                          </span>
                        }
                      </div>
                    </div>
                    <!-- Description -->
                    @if (item.description) {
                      <div
                        class="vms-timeline__description"
                        >
                        {{ item.description }}
                      </div>
                    }
                    <!-- Metadata -->
                    @if (item.metadata && hasVisibleMetadata(item.metadata)) {
                      <div
                        class="vms-timeline__metadata"
                        >
                        @for (meta of getMetadataEntries(item.metadata); track meta) {
                          <div
                            class="vms-timeline__metadata-item"
                            >
                            <span class="vms-timeline__metadata-label">{{ meta.key }}:</span>
                            <span class="vms-timeline__metadata-value">{{ meta.value }}</span>
                          </div>
                        }
                      </div>
                    }
                    <!-- Actions -->
                    @if (item.actions && item.actions.length > 0) {
                      <div
                        class="vms-timeline__actions"
                        >
                        @for (action of item.actions; track action) {
                          <button
                            type="button"
                            class="vms-timeline__action"
                            [disabled]="action.disabled"
                            (click)="onActionClick(item, action, $event)"
                            [attr.aria-label]="action.label"
                            >
                            @if (action.icon) {
                              <i
                                class="vms-timeline__action-icon"
                                [class]="action.icon"
                                aria-hidden="true"
                              ></i>
                            }
                            {{ action.label }}
                          </button>
                        }
                      </div>
                    }
                    <!-- Children (Nested Timeline) -->
                    @if (item.children && item.children.length > 0 && !item.collapsed) {
                      <div
                        class="vms-timeline__children"
                        >
                        @if (config.allowCollapse) {
                          <button
                            type="button"
                            class="vms-timeline__collapse-toggle"
                            (click)="toggleItemCollapse(item, $event)"
                            [attr.aria-expanded]="!item.collapsed"
                            [attr.aria-controls]="'timeline-children-' + item.id"
                            >
                            {{ item.collapsed ? 'Show' : 'Hide' }} {{ item.children.length }} sub-items
                          </button>
                        }
                        <div
                          class="vms-timeline__nested"
                          [id]="'timeline-children-' + item.id"
                          role="list"
                          [attr.aria-label]="'Sub-items for ' + item.title"
                          >
                          @for (child of item.children; track trackByItem($index, child)) {
                            <div
                              class="vms-timeline__child-item"
                              role="listitem"
                              >
                              <div class="vms-timeline__child-point"></div>
                              <div class="vms-timeline__child-content">
                                <div class="vms-timeline__child-title">{{ child.title }}</div>
                                @if (child.description) {
                                  <div
                                    class="vms-timeline__child-description"
                                    >
                                    {{ child.description }}
                                  </div>
                                }
                                @if (child.date) {
                                  <div
                                    class="vms-timeline__child-date"
                                    >
                                    <time [attr.datetime]="formatDateISO(child.date)">
                                      {{ formatDate(child.date) }}
                                    </time>
                                  </div>
                                }
                              </div>
                            </div>
                          }
                        </div>
                      </div>
                    }
                  </div>
                </div>
              </div>
            }
          }
        </div>
      }
    </div>
    `,
  styleUrl: './vms-timeline.component.scss'
})
export class VmsTimelineComponent implements OnInit, OnDestroy {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (Public API methods addItem/removeItem/updateItem/clearItems/expandAll/collapseAll
  //  reassign or mutate this in place.)
  @Input() items: VmsTimelineItem[] = [];
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (initializeDefaults() merges defaults into this in place.)
  @Input() config: VmsTimelineConfig = {};
  readonly loading = input(false);

  readonly itemClick = output<VmsTimelineClickEvent>();
  readonly actionClick = output<VmsTimelineClickEvent>();

  processedItems: any[] = [];
  private destroy$ = new Subject<void>(); //NOSONAR

  constructor(private readonly cdr: ChangeDetectorRef) { }

  ngOnInit(): void {
    this.initializeDefaults();
    this.processItems();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private initializeDefaults(): void {
    this.config = {
      layout: 'vertical',
      position: 'left',
      showDates: true,
      showIcons: true,
      showConnectors: true,
      groupByDate: false,
      sortOrder: 'desc',
      dateFormat: 'MMM dd, yyyy',
      theme: 'default',
      interactive: true,
      allowCollapse: true,
      ...this.config
    };
  }

  private processItems(): void {
    if (!this.items || this.items.length === 0) { // NOSONAR
      this.processedItems = [];
      return;
    }

    // Sort items
    const sortedItems = [...this.items].sort((a, b) => {
      const dateA = new Date(a.date).getTime();
      const dateB = new Date(b.date).getTime();
      return this.config.sortOrder === 'asc' ? dateA - dateB : dateB - dateA;
    });

    if (this.config.groupByDate) {
      this.processedItems = this.groupByDate(sortedItems);
    } else {
      this.processedItems = sortedItems;
    }

    this.cdr.markForCheck();
  }

  private groupByDate(items: VmsTimelineItem[]): any[] {
    const groups: { [key: string]: VmsTimelineItem[] } = {};

    items.forEach(item => {
      const dateKey = this.getDateKey(item.date);
      if (!groups[dateKey]) {
        groups[dateKey] = [];
      }
      groups[dateKey].push(item);
    });

    return Object.keys(groups).map(dateKey => ({
      isGroup: true,
      dateLabel: this.formatDateGroupLabel(dateKey),
      items: groups[dateKey]
    }));
  }

  private getDateKey(date: Date | string): string {
    const d = new Date(date);
    return d.toISOString().split('T')[0]; // YYYY-MM-DD
  }

  private formatDateGroupLabel(dateKey: string): string {
    const date = new Date(dateKey);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    if (this.isSameDate(date, today)) {
      return 'Today';
    } else if (this.isSameDate(date, yesterday)) {
      return 'Yesterday';
    } else {
      return this.formatDate(date);
    }
  }

  private isSameDate(date1: Date, date2: Date): boolean {
    return date1.toDateString() === date2.toDateString();
  }

  formatDate(date: Date | string): string {
    const d = new Date(date);
    return d.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  }

  formatDateISO(date: Date | string): string {
    return new Date(date).toISOString();
  }

  getItemColor(item: VmsTimelineItem): string {
    if (item.color) return item.color;

    const statusColors: { [key: string]: string } = {
      'pending': '#fbbf24',
      'in-progress': '#3b82f6',
      'completed': '#10b981',
      'cancelled': '#ef4444',
      'warning': '#f59e0b'
    };

    return statusColors[item.status || 'pending'] || '#6b7280'; // NOSONAR
  }

  getPointAriaLabel(item: VmsTimelineItem): string {
    const parts = [];
    if (item.status) parts.push(`Status: ${item.status}`);
    if (item.type) parts.push(`Type: ${item.type}`);
    return parts.join(', ') || 'Timeline point'; // NOSONAR
  }

  getDefaultIcon(item: VmsTimelineItem): string {
    const statusIcons: { [key: string]: string } = {
      'pending': '⏳',
      'in-progress': '🔄',
      'completed': '✅',
      'cancelled': '❌',
      'warning': '⚠️'
    };

    const typeIcons: { [key: string]: string } = {
      'milestone': '🏁',
      'event': '📅',
      'task': '📝',
      'note': '💬'
    };

    return statusIcons[item.status || ''] || typeIcons[item.type || ''] || '•'; // NOSONAR
  }

  formatStatus(status: string): string {
    return status.split('-').map(word =>
      word.charAt(0).toUpperCase() + word.slice(1)
    ).join(' ');
  }

  formatType(type: string): string {
    return type.charAt(0).toUpperCase() + type.slice(1);
  }

  hasVisibleMetadata(metadata: { [key: string]: any }): boolean {
    return Object.keys(metadata).some(key =>
      !key.startsWith('_') && metadata[key] != null
    );
  }

  getMetadataEntries(metadata: { [key: string]: any }): { key: string; value: any }[] {
    return Object.keys(metadata)
      .filter(key => !key.startsWith('_') && metadata[key] != null)
      .map(key => ({
        key: this.formatMetadataKey(key),
        value: metadata[key]
      }));
  }

  private formatMetadataKey(key: string): string {
    return key.replace(/([A-Z])/g, ' $1')
      .replace(/^./, str => str.toUpperCase())
      .trim();
  }

  onItemClick(item: VmsTimelineItem, event: Event): void {
    if (!this.config.interactive) return;

    this.itemClick.emit({
      item,
      originalEvent: event
    });
  }

  onItemKeyDown(item: VmsTimelineItem, event: KeyboardEvent): void {
    if (!this.config.interactive) return;

    if (event.key === 'Enter' || event.key === ' ') { // NOSONAR
      event.preventDefault();
      this.onItemClick(item, event);
    }
  }

  onActionClick(item: VmsTimelineItem, action: VmsTimelineAction, event: Event): void {
    event.stopPropagation();

    this.actionClick.emit({
      item,
      action: action.action,
      originalEvent: event
    });
  }

  toggleItemCollapse(item: VmsTimelineItem, event: Event): void {
    event.stopPropagation();

    item.collapsed = !item.collapsed;
    this.cdr.markForCheck();
  }

  trackByGroup(index: number, group: any): any {
    return group.isGroup ? group.dateLabel : group.id;
  }

  trackByItem(index: number, item: VmsTimelineItem): any {
    return item.id;
  }

  // Public API methods
  addItem(item: VmsTimelineItem): void {
    this.items.push(item);
    this.processItems();
  }

  removeItem(id: string | number): void {
    this.items = this.items.filter(item => item.id !== id);
    this.processItems();
  }

  updateItem(id: string | number, updates: Partial<VmsTimelineItem>): void {
    const item = this.items.find(item => item.id === id);
    if (item) {
      Object.assign(item, updates);
      this.processItems();
    }
  }

  getItem(id: string | number): VmsTimelineItem | undefined {
    return this.items.find(item => item.id === id);
  }

  clearItems(): void {
    this.items = [];
    this.processItems();
  }

  expandAll(): void {
    this.items.forEach(item => {
      if (item.children && item.children.length > 0) {
        item.collapsed = false;
      }
    });
    this.cdr.markForCheck();
  }

  collapseAll(): void {
    this.items.forEach(item => {
      if (item.children && item.children.length > 0) {
        item.collapsed = true;
      }
    });
    this.cdr.markForCheck();
  }

  scrollToItem(id: string | number): void {
    const element = document.getElementById(`timeline-item-${id}`);
    if (element) {
      element.scrollIntoView({
        behavior: 'smooth',
        block: 'center'
      });
    }
  }
}
