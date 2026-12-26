import { Component, Input, OnInit, input, output } from '@angular/core';

import { FormsModule } from '@angular/forms';

export interface ListViewItem {
  id: string | number;
  title: string;
  subtitle?: string;
  avatar?: string;
  selected?: boolean;
  disabled?: boolean;
  metadata?: { [key: string]: any };
  actions?: ListViewAction[];
}

export interface ListViewAction {
  id: string;
  label: string;
  icon?: string;
  primary?: boolean;
  disabled?: boolean;
}

export interface ListViewColumn {
  key: string;
  label: string;
  sortable?: boolean;
  width?: string;
  type?: 'text' | 'number' | 'date' | 'badge' | 'avatar' | 'actions';
  format?: (value: any) => string;
}

type ViewMode = 'list' | 'grid' | 'table';
type SelectionMode = 'none' | 'single' | 'multiple';

@Component({
  selector: 'vms-list-view',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="vms-list-view" [class]="getViewClasses()">
      <!-- Header Section -->
      @if (showHeader()) {
        <div class="list-header">
          <div class="header-content">
            <div class="header-info">
              @if (title()) {
                <h3 class="list-title">{{ title() }}</h3>
              }
              @if (showCount()) {
                <span class="item-count">
                  {{ getSelectedCount() }} of {{ items().length }} items
                  @if (getSelectedCount() > 0) {
                    <span>selected</span>
                  }
                </span>
              }
            </div>
            <div class="header-controls">
              <!-- Search -->
              @if (searchable()) {
                <div class="search-control">
                  <input
                    type="text"
                    [(ngModel)]="searchQuery"
                    (input)="onSearch()"
                    placeholder="Search..."
                    class="search-input"
                    [attr.aria-label]="'Search ' + title()">
                  <span class="search-icon">🔍</span>
                </div>
              }
              <!-- View Mode Toggle -->
              @if (allowViewToggle()) {
                <div class="view-toggle">
                  @for (mode of viewModes; track trackByMode($index, mode)) {
                    <button
                      class="view-btn"
                      [class.active]="viewMode === mode"
                      (click)="setViewMode(mode)"
                      [attr.aria-label]="mode + ' view'">
                      {{ getViewIcon(mode) }}
                    </button>
                  }
                </div>
              }
              <!-- Actions -->
              @if (headerActions()?.length) {
                <div class="header-actions">
                  @for (action of headerActions(); track trackByAction($index, action)) {
                    <button
                      class="action-btn"
                      [class.primary]="action.primary"
                      [disabled]="action.disabled"
                      (click)="onHeaderAction(action)"
                      [attr.aria-label]="action.label">
                      @if (action.icon) {
                        <span>{{ action.icon }}</span>
                      }
                      {{ action.label }}
                    </button>
                  }
                </div>
              }
            </div>
          </div>
          <!-- Bulk Actions -->
          @if (getSelectedCount() > 0 && bulkActions()?.length) {
            <div class="bulk-actions">
              <span class="bulk-info">{{ getSelectedCount() }} selected</span>
              <div class="bulk-action-buttons">
                @for (action of bulkActions(); track trackByAction($index, action)) {
                  <button
                    class="bulk-action-btn"
                    [disabled]="action.disabled"
                    (click)="onBulkAction(action)"
                    [attr.aria-label]="action.label + ' for selected items'">
                    @if (action.icon) {
                      <span>{{ action.icon }}</span>
                    }
                    {{ action.label }}
                  </button>
                }
              </div>
            </div>
          }
        </div>
      }
    
      <!-- List Content -->
      <div class="list-content" [class.loading]="loading()">
        <!-- List View -->
        @if (viewMode === 'list') {
          <div class="list-view">
            @for (item of filteredItems; track trackByItem(i, item); let i = $index) {
              <div
                class="list-item"
                [class]="getItemClasses(item)"
                (click)="onItemClick(item)"
                [attr.data-item-id]="item.id"
                [attr.aria-label]="getItemAriaLabel(item)">
                <!-- Selection Checkbox -->
                @if (selectionMode() !== 'none') {
                  <div class="item-selection">
                    <input
                      type="checkbox"
                      [checked]="item.selected"
                      (change)="toggleSelection(item, $event)"
                      (click)="$event.stopPropagation()"
                      [attr.aria-label]="'Select ' + item.title">
                  </div>
                }
                <!-- Avatar -->
                @if (item.avatar) {
                  <div class="item-avatar">
                    <img [src]="item.avatar" [alt]="item.title">
                  </div>
                }
                <!-- Content -->
                <div class="item-content">
                  <div class="item-main">
                    <h4 class="item-title">{{ item.title }}</h4>
                    @if (item.subtitle) {
                      <p class="item-subtitle">{{ item.subtitle }}</p>
                    }
                  </div>
                  <!-- Metadata -->
                  @if (item.metadata && showMetadata()) {
                    <div class="item-metadata">
                      @for (meta of getMetadataArray(item.metadata); track trackByMetadata($index, meta)) {
                        <span
                          class="metadata-item">
                          <strong>{{ meta.key }}:</strong> {{ meta.value }}
                        </span>
                      }
                    </div>
                  }
                </div>
                <!-- Actions -->
                @if (item.actions?.length) {
                  <div class="item-actions">
                    @for (action of item.actions; track trackByAction($index, action)) {
                      <button
                        class="item-action-btn"
                        [class.primary]="action.primary"
                        [disabled]="action.disabled || item.disabled"
                        (click)="onItemAction(action, item, $event)"
                        [attr.aria-label]="action.label + ' for ' + item.title">
                        @if (action.icon) {
                          <span>{{ action.icon }}</span>
                        }
                        @if (!action.icon) {
                          <span>{{ action.label }}</span>
                        }
                      </button>
                    }
                  </div>
                }
              </div>
            }
          </div>
        }
    
        <!-- Grid View -->
        @if (viewMode === 'grid') {
          <div class="grid-view">
            @for (item of filteredItems; track trackByItem($index, item)) {
              <div
                class="grid-item"
                [class]="getItemClasses(item)"
                (click)="onItemClick(item)"
                [attr.data-item-id]="item.id">
                <!-- Selection -->
                @if (selectionMode() !== 'none') {
                  <div class="grid-item-selection">
                    <input
                      type="checkbox"
                      [checked]="item.selected"
                      (change)="toggleSelection(item, $event)"
                      (click)="$event.stopPropagation()">
                  </div>
                }
                <!-- Avatar -->
                @if (item.avatar) {
                  <div class="grid-item-avatar">
                    <img [src]="item.avatar" [alt]="item.title">
                  </div>
                }
                <!-- Content -->
                <div class="grid-item-content">
                  <h4 class="grid-item-title">{{ item.title }}</h4>
                  @if (item.subtitle) {
                    <p class="grid-item-subtitle">{{ item.subtitle }}</p>
                  }
                </div>
                <!-- Actions -->
                @if (item.actions?.length) {
                  <div class="grid-item-actions">
                    @for (action of item.actions; track trackByAction($index, action)) {
                      <button
                        class="grid-action-btn"
                        [disabled]="action.disabled || item.disabled"
                        (click)="onItemAction(action, item, $event)"
                        [title]="action.label">
                        {{ action.icon || action.label }}
                      </button>
                    }
                  </div>
                }
              </div>
            }
          </div>
        }
    
        <!-- Table View -->
        @if (viewMode === 'table') {
          <div class="table-view">
            <table class="data-table">
              <thead>
                <tr>
                  @if (selectionMode() !== 'none') {
                    <th class="selection-column">
                      @if (selectionMode() === 'multiple') {
                        <input
                          type="checkbox"
                          [checked]="isAllSelected()"
                          [indeterminate]="isSomeSelected()"
                          (change)="toggleSelectAll($event)"
                          [attr.aria-label]="'Select all items'">
                      }
                    </th>
                  }
                  @for (column of columns(); track trackByColumn($index, column)) {
                    <th
                      class="table-header"
                      [class.sortable]="column.sortable"
                      [style.width]="column.width"
                      (click)="onSort(column)">
                      {{ column.label }}
                      @if (column.sortable && sortColumn === column.key) {
                        <span class="sort-indicator">
                          {{ sortDirection === 'asc' ? '▲' : '▼' }}
                        </span>
                      }
                    </th>
                  }
                  @if (showTableActions()) {
                    <th class="actions-column">Actions</th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (item of filteredItems; track trackByItem($index, item)) {
                  <tr
                    class="table-row"
                    [class]="getItemClasses(item)"
                    (click)="onItemClick(item)">
                    @if (selectionMode() !== 'none') {
                      <td class="selection-cell">
                        <input
                          type="checkbox"
                          [checked]="item.selected"
                          (change)="toggleSelection(item, $event)"
                          (click)="$event.stopPropagation()">
                      </td>
                    }
                    @for (column of columns(); track trackByColumn($index, column)) {
                      <td
                        class="table-cell"
                        [class]="'cell-' + column.type">
                        @switch (column.type) {
                          @case ('avatar') {
                            <img [src]="getValue(item, column.key)" [alt]="item.title" class="cell-avatar">
                          }
                          @case ('badge') {
                            <span class="cell-badge" [class]="'badge-' + getValue(item, column.key)">
                              {{ getValue(item, column.key) }}
                            </span>
                          }
                          @default {
                            <span>{{ formatValue(getValue(item, column.key), column) }}</span>
                          }
                        }
                      </td>
                    }
                    @if (showTableActions()) {
                      <td class="actions-cell">
                        @for (action of item.actions; track trackByAction($index, action)) {
                          <button
                            class="table-action-btn"
                            [disabled]="action.disabled || item.disabled"
                            (click)="onItemAction(action, item, $event)"
                            [title]="action.label">
                            {{ action.icon || action.label }}
                          </button>
                        }
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
    
        <!-- Empty State -->
        @if (filteredItems.length === 0 && !loading()) {
          <div class="empty-state">
            <div class="empty-icon">📋</div>
            <h4 class="empty-title">{{ emptyTitle() || 'No items found' }}</h4>
            <p class="empty-message">{{ emptyMessage() || 'Try adjusting your search or filters' }}</p>
            @if (emptyAction()) {
              <button class="empty-action-btn" (click)="onEmptyAction()">
                {{ emptyAction()?.label }}
              </button>
            }
          </div>
        }
    
        <!-- Loading State -->
        @if (loading()) {
          <div class="loading-state">
            <div class="loading-spinner"></div>
            <span>Loading...</span>
          </div>
        }
      </div>
    
      <!-- Footer -->
      @if (showFooter()) {
        <div class="list-footer">
          <div class="footer-info">
            Showing {{ filteredItems.length }} of {{ items().length }} items
          </div>
          @if (paginated()) {
            <div class="pagination-controls">
              <!-- Add pagination controls here if needed -->
              <span>Page {{ currentPage }} of {{ totalPages }}</span>
            </div>
          }
        </div>
      }
    </div>
    `,
  styleUrls: ['./vms-list-view.component.scss']
})
export class VmsListViewComponent implements OnInit {
  readonly items = input<ListViewItem[]>([]);
  readonly columns = input<ListViewColumn[]>([]);
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(viewMode)] binding: setViewMode() sets this directly and emits viewModeChange.)
  @Input() viewMode: ViewMode = 'list';
  readonly selectionMode = input<SelectionMode>('none');
  readonly title = input<string>('');
  readonly searchable = input<boolean>(true);
  readonly sortable = input<boolean>(true);
  readonly loading = input<boolean>(false);
  readonly showHeader = input<boolean>(true);
  readonly showFooter = input<boolean>(false);
  readonly showCount = input<boolean>(true);
  readonly showMetadata = input<boolean>(true);
  readonly showTableActions = input<boolean>(true);
  readonly allowViewToggle = input<boolean>(true);
  readonly paginated = input<boolean>(false);
  readonly pageSize = input<number>(20);
  readonly emptyTitle = input<string>('');
  readonly emptyMessage = input<string>('');
  readonly emptyAction = input<{ label: string; action: () => void } | null>(null);
  readonly headerActions = input<ListViewAction[]>([]);
  readonly bulkActions = input<ListViewAction[]>([]);

  readonly itemClick = output<ListViewItem>(); //NOSONAR
  readonly itemAction = output<{ action: ListViewAction; item: ListViewItem }>(); //NOSONAR
  readonly headerAction = output<ListViewAction>(); //NOSONAR
  readonly bulkAction = output<{ action: ListViewAction; items: ListViewItem[] }>(); //NOSONAR
  readonly selectionChange = output<ListViewItem[]>(); //NOSONAR
  readonly viewModeChange = output<ViewMode>(); //NOSONAR
  readonly search = output<string>(); //NOSONAR
  readonly sort = output<{ column: string; direction: 'asc' | 'desc' }>();

  // Component state
  readonly viewModes: ViewMode[] = ['list', 'grid', 'table'];
  searchQuery: string = '';
  filteredItems: ListViewItem[] = [];
  sortColumn: string = '';
  sortDirection: 'asc' | 'desc' = 'asc';
  currentPage: number = 1;

  ngOnInit(): void {
    this.filteredItems = [...this.items()];
    this.applyFilters();
  }

  // View Management
  getViewClasses(): string {
    return `view-${this.viewMode} selection-${this.selectionMode()}`;
  }

  getViewIcon(mode: string): string {
    switch (mode) {
      case 'list': return '☰';
      case 'grid': return '⊞';
      case 'table': return '⊟';
      default: return '☰';
    }
  }

  setViewMode(mode: ViewMode): void {
    this.viewMode = mode;
    this.viewModeChange.emit(mode);
  }

  // Search & Filter
  onSearch(): void {
    this.applyFilters();
    this.search.emit(this.searchQuery);
  }

  private applyFilters(): void {
    let filtered = [...this.items()];

    // Apply search filter
    if (this.searchQuery.trim()) {
      const query = this.searchQuery.toLowerCase();
      filtered = filtered.filter(item => 
        item.title.toLowerCase().includes(query) ||
        (item.subtitle?.toLowerCase().includes(query))
      );
    }

    // Apply sorting
    if (this.sortColumn) {
      filtered.sort((a, b) => {
        const aVal = this.getValue(a, this.sortColumn);
        const bVal = this.getValue(b, this.sortColumn);
        const comparison = aVal < bVal ? -1 : aVal > bVal ? 1 : 0; //NOSONAR
        return this.sortDirection === 'asc' ? comparison : -comparison;
      });
    }

    this.filteredItems = filtered;
  }

  // Sorting
  onSort(column: ListViewColumn): void {
    if (!column.sortable) return;

    if (this.sortColumn === column.key) {
      this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortColumn = column.key;
      this.sortDirection = 'asc';
    }

    this.applyFilters();
    this.sort.emit({ column: column.key, direction: this.sortDirection });
  }

  // Selection Management
  toggleSelection(item: ListViewItem, event: Event): void {
    const target = event.target as HTMLInputElement;
    
    if (this.selectionMode() === 'single') {
      // Clear all other selections
      this.items().forEach(i => i.selected = false);
    }
    
    item.selected = target.checked;
    this.selectionChange.emit(this.getSelectedItems());
  }

  toggleSelectAll(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.filteredItems.forEach(item => item.selected = target.checked);
    this.selectionChange.emit(this.getSelectedItems());
  }

  isAllSelected(): boolean {
    return this.filteredItems.length > 0 && this.filteredItems.every(item => item.selected);
  }

  isSomeSelected(): boolean {
    return this.filteredItems.some(item => item.selected) && !this.isAllSelected();
  }

  getSelectedItems(): ListViewItem[] {
    return this.items().filter(item => item.selected);
  }

  getSelectedCount(): number {
    return this.getSelectedItems().length;
  }

  // Event Handlers
  onItemClick(item: ListViewItem): void {
    if (item.disabled) return;
    this.itemClick.emit(item);
  }

  onItemAction(action: ListViewAction, item: ListViewItem, event: Event): void {
    event.stopPropagation();
    this.itemAction.emit({ action, item });
  }

  onHeaderAction(action: ListViewAction): void {
    this.headerAction.emit(action);
  }

  onBulkAction(action: ListViewAction): void {
    this.bulkAction.emit({ action, items: this.getSelectedItems() });
  }

  onEmptyAction(): void {
    const emptyAction = this.emptyAction();
    if (emptyAction) {
      emptyAction.action();
    }
  }

  // Utility Methods
  getItemClasses(item: ListViewItem): string {
    const classes = [];
    if (item.selected) classes.push('selected');
    if (item.disabled) classes.push('disabled');
    return classes.join(' ');
  }

  getItemAriaLabel(item: ListViewItem): string {
    let label = item.title;
    if (item.subtitle) label += `, ${item.subtitle}`;
    if (item.selected) label += ', selected';
    if (item.disabled) label += ', disabled';
    return label;
  }

  getValue(item: ListViewItem, key: string): any {
    const keys = key.split('.');
    let value = item as any;
    for (const k of keys) {
      value = value?.[k];
    }
    return value;
  }

  formatValue(value: any, column: ListViewColumn): string {
    if (column.format) {
      return column.format(value);
    }
    return String(value || '');
  }

  getMetadataArray(metadata: { [key: string]: any }): Array<{ key: string; value: any }> {
    return Object.entries(metadata).map(([key, value]) => ({ key, value }));
  }

  get totalPages(): number {
    return Math.ceil(this.items().length / this.pageSize());
  }

  // Track By Functions
  trackByItem(index: number, item: ListViewItem): string | number {
    return item.id;
  }

  trackByAction(index: number, action: ListViewAction): string {
    return action.id;
  }

  trackByColumn(index: number, column: ListViewColumn): string {
    return column.key;
  }

  trackByMode(index: number, mode: string): string {
    return mode;
  }

  trackByMetadata(index: number, meta: { key: string; value: any }): string {
    return meta.key;
  }
}
