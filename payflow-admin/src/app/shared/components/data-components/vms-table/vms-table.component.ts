import { Router } from '@angular/router';
import { Component, ElementRef, AfterViewInit, input, output, viewChild, computed, ChangeDetectionStrategy } from '@angular/core';
import { trigger, state, style, transition, animate } from '@angular/animations';
import { CommonModule } from '@angular/common';
import { VmsCheckboxComponent } from '../../forms-components/vms-checkbox/vms-checkbox.component';
import { VmsSwitchComponent } from '../../forms-components/vms-switch/vms-switch.component';

export interface TableColumn {
  key: string;
  label: string;
  width?: string;
  filterFormat?: string;
  type?: 'text' | 'number' | 'date' | 'badge' | 'action' | 'img';
  descp_key?: string;
  descp_type?: 'text' | 'number' | 'date' | 'badge' | 'action';
  descp_filterFormat?: string;
  badgeMapping?: {
    colors: { [key: string]: string };
  };
  /** Freezes this column so it stays visible while the rest of the table scrolls horizontally.
   * Sticky columns must be contiguous from the start of `columns` (immediately after any
   * leading actions column pinned via `actionsPosition: 'start'` + `stickyActions`). */
  sticky?: boolean;
}

export interface TableRow {
  id: string | number;
  [key: string]: any;
  expandedData?: { [key: string]: any };
  expandedList?: { [key: string]: any }[];
}

export interface ActionOption {
  label: string;
  route?: string;
  binding?: string[];
  icon?: string;
  // Optional disabled flag or function. If boolean, applies to all rows;
  // if a function, it receives the row and should return true when the option is disabled.
  disabled?: boolean | ((row: TableRow) => boolean);
}

@Component({
  selector: 'vms-table',
  standalone: true,
  imports: [CommonModule, VmsCheckboxComponent, VmsSwitchComponent],
  templateUrl: './vms-table.component.html',
  styleUrl: './vms-table.component.css',
  // Inputs are signal-based, so OnPush updates reactively. This cuts the app-wide
  // re-render cost since this table is on nearly every list screen.
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [
    trigger('expandCollapse', [
      state('collapsed', style({
        height: '0',
        opacity: 0,
        overflow: 'hidden'
      })),
      state('expanded', style({
        height: '*',
        opacity: 1,
        overflow: 'hidden'
      })),
      transition('collapsed => expanded', [
        animate('300ms ease-in-out')
      ]),
      transition('expanded => collapsed', [
        animate('300ms ease-in-out')
      ])
    ])
  ]
})
export class VmsTableComponent implements AfterViewInit {
  readonly columns = input<TableColumn[]>([]);
  readonly expanded_columns = input<TableColumn[]>([]);
  readonly data = input<TableRow[]>([]);
  readonly expandable = input(false);
  readonly expandedType = input<'default' | 'event'>('default');
  readonly onRowClickRoute = input<{ route: string; binding: string[]; } | null>(null);
  readonly options = input<ActionOption[]>([]);
  /** Where the actions column (built from `options`) is rendered relative to `columns`. */
  readonly actionsPosition = input<'start' | 'end'>('end');
  /** Freezes the actions column in place when `actionsPosition` is 'start'. */
  readonly stickyActions = input(false);
  readonly loading = input(false);
  readonly emptyMessage = input('No data available');
  readonly showCheckboxes = input(false);
  /** Key in the row object that holds the boolean toggle value (e.g. 'isEnabled') */
  readonly toggleKey = input('');
  /** Label shown in the toggle column header */
  readonly toggleLabel = input('Enabled');

  readonly rowSelected = output<{ row: TableRow; selected: boolean }>();
  readonly allRowsSelected = output<{ selected: boolean }>();
  readonly actionClicked = output<any>();
  readonly emitAttribute = output<any>();
  /** Emits { row, value } when a toggle switch is changed */
  readonly toggleChanged = output<{ row: TableRow; value: boolean }>();

  readonly tableRef = viewChild.required<ElementRef<HTMLTableElement>>('vmsTable');

  expandedRows: Set<string | number> = new Set();
  selectedRows: Set<any> = new Set();
  openDropdownIndex: number | null = null;
  columnWidths: string[] = [];

  // Must stay in sync with the `.actions-col-start` width in vms-table.component.css —
  // this is the assumed offset used to position sticky columns after it; a mismatch
  // leaves an uncovered gap where scrolled content bleeds through during horizontal scroll.
  private static readonly DEFAULT_ACTIONS_WIDTH_PX = 64;
  private static readonly DEFAULT_COLUMN_WIDTH_PX = 120;

  /** Left offset (px) for each sticky column/actions-cell, keyed by column key
   * (or '__actions__'), in left-to-right order. Assumes sticky columns are
   * contiguous from the start of `columns()`. */
  readonly stickyOffsets = computed<Record<string, number>>(() => {
    const offsets: Record<string, number> = {};
    let left = 0;

    if (this.actionsPosition() === 'start' && this.options().length > 0 && this.stickyActions()) {
      offsets['__actions__'] = left;
      left += VmsTableComponent.DEFAULT_ACTIONS_WIDTH_PX;
    }

    for (const col of this.columns()) {
      if (!col.sticky) break;
      offsets[col.key] = left;
      left += this.parseWidthPx(col.width);
    }

    return offsets;
  });

  /** Key of the right-most sticky cell ('__actions__' or a column key), used to draw the
   * divider shadow between the frozen and scrollable regions. */
  readonly lastStickyKey = computed<string | null>(() => {
    const keys = Object.keys(this.stickyOffsets());
    return keys.length ? keys[keys.length - 1] : null;
  });

  private parseWidthPx(width?: string): number {
    if (!width) return VmsTableComponent.DEFAULT_COLUMN_WIDTH_PX;
    const parsed = parseFloat(width);
    return isNaN(parsed) ? VmsTableComponent.DEFAULT_COLUMN_WIDTH_PX : parsed;
  }

  constructor(private readonly router: Router) { }

  ngAfterViewInit() { //NOSONAR
    // Implementation for AfterViewInit interface
    // Add any post-view initialization logic here if needed
  }

  // Check if all rows are selected
  isAllRowsSelected(): boolean {
    return this.data().length > 0 && this.data().every(row => this.selectedRows.has(row.id));
  }

  // Check if a specific row is selected
  isRowSelected(rowId: string | number): boolean {
    return this.selectedRows.has(rowId);
  }

  // Handle header checkbox change (select/deselect all)
  onHeaderCheckboxChange(checked: boolean): void {
    if (checked) {
      // Select all rows
      this.data().forEach(row => this.selectedRows.add(row.id));
    } else {
      // Deselect all rows
      this.selectedRows.clear();
    }
    this.allRowsSelected.emit({ selected: checked });
  }

  // Handle individual row checkbox change
  onRowCheckboxChange(row: TableRow, checked: boolean): void {
    if (checked) {
      this.selectedRows.add(row.id);
    } else {
      this.selectedRows.delete(row.id);
    }
    this.rowSelected.emit({ row, selected: checked });
  }

  // Handle row expansion (different from toggleRow to match template usage)
  onRowExpanded(rowId: string | number): void {
    this.toggleRow(rowId);
  }

  // Add attribute method for event table
  addAttribute(row: TableRow): void {
    this.emitAttribute.emit(row);
  }

  toggleRow(rowId: string | number) {
    if (!this.expandable()) return;
    if (this.expandedRows.has(rowId)) {
      this.expandedRows.delete(rowId);
    } else {
      this.expandedRows.add(rowId);
    }
  }

  isRowExpanded(rowId: string | number): boolean {
    return this.expandedRows.has(rowId);
  }

  getDescpValue(row: TableRow, key: string): any {
    if (!key) return '';
    return key.split('.').reduce((acc: any, part: string) => {
      return acc && typeof acc === 'object' && part in acc ? acc[part] : undefined;
    }, row);
  }

  getBindedRoute(option: ActionOption, row: TableRow): (string | number)[] | null {
    if (option?.route) {
      let route = option.route;
      // Replace placeholders in the route with actual values
      option?.binding?.forEach(key => {
        const value = key.split('.').reduce((acc: any, part: string) => {
          return acc && typeof acc === 'object' && part in acc ? (acc as Record<string, unknown>)[part] : undefined;
        }, row);
        const actualValue = value !== undefined && value !== null ? String(value) : key; // NOSONAR
        route = route.replace(`:${key}`, actualValue);
      });
      // Split the route by '/' to create array for Angular router
      return route.split('/').filter(segment => segment !== '');
    } else {
      return null;
    }
  }
  getStatusClass(status: string, badgeMapping?: { colors: { [key: string]: string } }): string {
    // If badgeMapping is provided, use it to determine the color class
    if (badgeMapping?.colors?.[status] !== undefined) {
      const colorType = badgeMapping.colors[status];
      // If colorType is empty string, use default
      if (colorType === '') {
        return 'status-default';
      }
      return `status-${colorType}`;
    }

    // Fallback to original logic
    switch (status?.toLowerCase()) {
      case 'active':
        return 'status-active';
      case 'inactive':
        return 'status-inactive';
      case 'suspended':
        return 'status-inactive';
      case 'premium':
        return 'status-premium';
      case 'approved':
        return 'status-approved';
      case 'unapproved':  
        return 'status-unapproved';
      case 'rejected':
        return 'status-rejected';
      case 'pending':
        return 'status-pending';
      default:
        return 'status-default';
    }
  }

  trackByRowId(index: number, row: TableRow): string | number {
    return row.id;
  }

  toggleDropdown(event: MouseEvent, index: number) {
    event.stopPropagation();
    this.openDropdownIndex = this.openDropdownIndex === index ? null : index;
  }

  closeDropdown(event: MouseEvent) {
    this.openDropdownIndex = null;
  }

  navigateWithOption(option: any, row: TableRow) {
    // Respect disabled state if provided
    if (this.isOptionDisabled(option, row)) return;

    const routeArr = this.getBindedRoute(option, row);
    if (routeArr) {
      this.router.navigate(routeArr);
    } else {
      this.actionClicked.emit({ option: option, row: row });
    }
  }

  // Determine whether an action option is disabled for a given row
  isOptionDisabled(option: ActionOption, row: TableRow): boolean {
    if (option == null) return false;
    const dis = (option as any).disabled;
    if (typeof dis === 'boolean') return dis;
    if (typeof dis === 'function') {
      try {
        return (dis as ((r: TableRow) => boolean))(row);
      } catch (e) {
        console.error('Error evaluating disabled function for action option:', e);
        return false;
      }
    }
    return false;
  }

  navigateWithRoute(routeConfig: { route: string; binding: string[]; }, row: TableRow) {
    const routeArr = this.getBindedRouteFromConfig(routeConfig, row);
    if (routeArr) {
      this.router.navigate(routeArr);
    }
  }

  getBindedRouteFromConfig(routeConfig: { route: string; binding: string[]; }, row: TableRow): any[] | null {
    if (routeConfig?.route) {
      let route = routeConfig.route;
      routeConfig.binding.forEach(key => {
        const value = key.split('.').reduce((acc: any, part: string) => acc && acc[part], row); // NOSONAR
        route = route.replace(`:${key}`, value !== undefined && value !== null ? value : key); // NOSONAR
      });
      return route.split('/');
    } else {
      return null;
    }
  }

  // Handle image loading errors
  onImageError(event: Event): void {
    const target = event.target as HTMLImageElement;
    // Set a default image or hide the image on error
    target.src = 'assets/images/cmpnylogo.png';  // fallback image
    // Alternatively, you can hide the image: target.style.display = 'none';
  }

  onToggleChange(row: TableRow, value: boolean): void {
    if (this.toggleKey()) {
      row[this.toggleKey()] = value;
    }
    this.toggleChanged.emit({ row, value });
  }
}
