import { Component, OnInit, ChangeDetectorRef, inject } from '@angular/core';
import { DatePipe } from '@angular/common';
import {
  PfBadgeComponent, PfDescriptionItem, PfDescriptionListComponent, PfPaginationComponent, PfSectionComponent, PfSelectOption, PfSidePanelComponent,
  PfTableComponent, TableColumn, badgeText, badgeTone,
  PfPillFilter, PfPillValue, PfFilterPillsComponent, injectPhone, shortDateColumns,
} from '../ui';
import { ApiService } from '../shared/services/api.service';



interface ActivityListData {
  _id: string;
  module_name: string;
  module_label?: string;
  created_by_name: string;
  created_by_email?: string;
  user_role?: string;
  user_role_name?: string;
  action: string;
  action_description?: string;
  status?: string;
  changed_fields?: string[];
  old_data?: string;
  new_data?: string;
  ip?: string;
  user_agent?: string;
  createdAt: string;
  updatedAt?: string;
  old_data_val?: string;
  new_data_val?: string;
  merchant_id?: string;
  merchant_name?: string;
}

interface DataChange {
  path: string;
  oldValue: any;
  newValue: any;
}

interface ExpandedTrailRow {
  field_name: string;
  previous_value: string;
  updated_value: string;
  changed: boolean;
}

interface FilterModel {
  model: string;
  filters: any;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: number;
  fields: string[];
}

interface Filters {
  module_name: string;
  action: string;
  created_by_name: string;
  user_role: string;
  status: string;
  merchant_id: string;
}

@Component({
  selector: 'app-activity-list',
  imports: [
    PfFilterPillsComponent, PfBadgeComponent, PfDescriptionListComponent, PfPaginationComponent, PfSectionComponent, PfSidePanelComponent, PfTableComponent,
  ],
  providers: [DatePipe],
  templateUrl: './activity-list.component.html',
  styleUrl: './activity-list.component.scss'
})
export class ActivityListComponent implements OnInit {
  private readonly apiService = inject(ApiService);
  private readonly cd = inject(ChangeDetectorRef);
  private readonly datePipe = inject(DatePipe);

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  items: ActivityListData[] = [];
  isLoading = true;

  filtermodel: FilterModel = {
    model: "adminLogs",
    filters: {},
    sortby: "updatedAt",
    page: 1,
    pagesize: 10,
    sortdirection: -1,
    fields: ['module_name', 'module_label', 'old_data', 'new_data', 'action', 'created_by_name', 'created_by_email', 'createdAt',
      'user_role', 'user_role_name', 'action_description', 'status', 'user_agent', 'ip', 'changed_fields', 'merchant_id', 'merchant_name']
  };

  filters: Filters = {
    module_name: "",
    action: "",
    created_by_name: "",
    user_role: "",
    status: "",
    merchant_id: ""
  };

  // Activity Type (action) options - exact-match select, includes only relevant admin panel actions
  actionOptions: PfSelectOption[] = [
    { id: 'Create', itemName: 'Create' },
    { id: 'Update', itemName: 'Update' },
    { id: 'Delete', itemName: 'Delete' },
    { id: 'Restore', itemName: 'Restore' },
    { id: 'Approve', itemName: 'Approve' },
    { id: 'Reject', itemName: 'Reject' },
    { id: 'Role Assignment', itemName: 'Role Assignment' },
    { id: 'Password Reset', itemName: 'Password Reset' },
    { id: 'Login', itemName: 'Login' },
    { id: 'Logout', itemName: 'Logout' },
    { id: 'Export', itemName: 'Export' },
    { id: 'Failed_Login', itemName: 'Failed Login' }
  ];

  // Status options - exact-match select
  statusOptions: PfSelectOption[] = [
    { id: 'Success', itemName: 'Success' },
    { id: 'Failure', itemName: 'Failure' }
  ];

  // Merchant options - populated from the merchant list API so the admin can
  // filter Activity Logs down to changes made for a specific merchant.
  merchantOptions: PfSelectOption[] = [];

  /** What the pills show as applied: the date range, an option per list, and the text fields. */
  pillValues: Record<string, PfPillValue> = {};
  pills: PfPillFilter[] = this.buildPills();

  /** The date range, as { dateRange: { start, end } } with days as DD/MM/YYYY. */
  appliedFilters: any = {};

  initdone = false;

  // Table configuration
  tableColumns: TableColumn[] = [
    { key: 'user_name', label: 'User name', descp_key: 'created_by_email', card: 'summary' },
    { key: 'module_display', label: 'Module', card: 'title' },
    {
      key: 'status', label: 'Status', type: 'badge', card: 'detail', badgeMapping: {
        colors: {
          Success: 'green',
          Failure: 'red',
          NA: 'grey',
        }
      }
    },
    {
      key: 'action_label', label: 'Activity type', type: 'badge', badgeMapping: {
        colors: {
          // Create-like actions
          Add: 'green',
          Create: 'green',
          create: 'green',
          // Update-like actions
          Update: 'blue',
          update: 'blue',
          Activate: 'blue',
          Approve: 'blue',
          Provider: 'blue',
          // Destructive / failure actions
          Delete: 'red',
          delete: 'red',
          Deactivate: 'red',
          Reject: 'red',
          'Failed Login': 'red',
          // Session / account actions
          Login: 'grey',
          Logout: 'grey',
          Timeout: 'orange',
          'Role Assignment': 'orange',
          'Password Reset': 'orange', //NOSONAR
          System: 'grey',
          // Read / export access
          View: 'grey',
          Export: 'blue',
          NA: 'grey',
        }
      }
    },
    { key: 'createdAt', label: 'Updated on', type: 'date', filterFormat: 'dd MMM yyyy, HH:mm:ss', card: 'summary' },
    { key: 'merchant_display', label: 'Merchant' },
    { key: 'role_name', label: 'Role', descp_key: 'role_id' }
  ];

  protected readonly phone = injectPhone();
  protected readonly phoneColumns = shortDateColumns(this.tableColumns, 'createdAt');

  tableData: any[] = [];

  // Row-actions shown in the table's trailing action cell (opens the details)
  rowActions = [{ label: 'View changes', icon: 'eye' }];

  // Details panel state
  isModalOpen = false;
  selectedActivity: any = null;

  ngOnInit(): void {
    this.loadMerchants();
    this.filterdata();
  }

  /**
   * Load the active merchant list for the "Merchant" filter dropdown.
   */
  loadMerchants(): void {
    this.apiService.get('/merchant/merchant/getMerchantList').subscribe({
      next: (res: any) => {
        const list = res?.data || [];
        this.merchantOptions = list.map((m: any) => ({ id: m._id, itemName: m.name }));
        this.pills = this.buildPills();
        this.cd.detectChanges();
      },
      error: (error) => {
        console.error('Error fetching merchant list:', error);
      }
    });
  }

  // Open the details of the clicked row
  onActionClick(event: any): void {
    this.selectedActivity = event?.row ?? null;
    this.isModalOpen = true;
  }

  onCloseModal(): void {
    this.isModalOpen = false;
    this.selectedActivity = null;
  }

  get facts(): PfDescriptionItem[] {
    const activity = this.selectedActivity;
    return [
      { label: 'User', value: activity.created_by_name },
      { label: 'Role', value: activity.user_role },
      { label: 'Merchant', value: activity.merchant_display },
      { label: 'Module', value: activity.module_display },
      { label: 'Activity type', value: activity.action_label, key: 'action_label' },
      { label: 'Status', value: activity.status, key: 'status' },
      { label: 'Updated on', value: this.dayAndTime(activity.createdAt) },
    ];
  }

  private dayAndTime(value: string): string {
    return Number.isNaN(Date.parse(value)) ? value : (this.datePipe.transform(value, 'dd MMM yyyy, HH:mm:ss') ?? value);
  }

  protected readonly badgeText = badgeText;

  /** The same colours as in the table. */
  protected badgeType(key: string, value: unknown): 'success' | 'warning' | 'danger' | 'info' | 'secondary' {
    const tone = badgeTone(value, this.tableColumns.find(column => column.key === key)?.badgeMapping?.colors);
    return tone === 'pending' ? 'info' : tone === 'neutral' ? 'secondary' : tone;
  }

  search() {
    // Reset pagination when searching
    this.paginator.page = 1;
    this.filtermodel.page = 1;
    this.filterdata();
  }

  private buildPills(): PfPillFilter[] {
    return [
      { key: 'dateRange', label: 'Date range', type: 'date' },
      { key: 'status', label: 'Status', type: 'select', options: this.statusOptions },
      { key: 'action', label: 'Activity type', type: 'select', options: this.actionOptions },
      { key: 'merchant_id', label: 'Merchant', type: 'select', options: this.merchantOptions },
      { key: 'module_name', label: 'Module name' },
      { key: 'user_role', label: 'User role' },
      { key: 'created_by_name', label: 'Creator' },
    ];
  }

  onFilter({ key, value }: { key: string; value: PfPillValue }): void {
    this.pillValues = { ...this.pillValues, [key]: value };
    if (key === 'dateRange') {
      this.appliedFilters = { dateRange: value };
    } else {
      // A list holds one option; the server gets its id.
      const text = typeof value === 'string' ? value : String((value as PfSelectOption | null)?.id ?? '');
      this.filters = { ...this.filters, [key]: text };
    }
    this.search();
  }

  convertDateFormat(dateString: string): string {
    if (!dateString) return '';

    // Convert DD/MM/YYYY to YYYY-MM-DD
    const parts = dateString.split('/');
    if (parts.length === 3) {
      const [day, month, year] = parts;
      return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    }
    return dateString;
  }

  /**
   * Deep comparison method to find all changes between old and new data
   * Uses recursion for nested objects and arrays
   * Implements backtracking to avoid duplicate change detection
   */
  private compareObjects(oldData: any, newData: any, path: string = '', detectedChanges: Set<string> = new Set()): DataChange[] { // NOSONAR
    const changes: DataChange[] = [];

    // Handle null/undefined cases
    if (oldData === null || oldData === undefined || newData === null || newData === undefined) {
      if (oldData !== newData) {
        const changePath = path || 'root';
        if (!detectedChanges.has(changePath)) {
          detectedChanges.add(changePath);
          changes.push({
            path: changePath,
            oldValue: oldData,
            newValue: newData
          });
        }
      }
      return changes;
    }

    // Get the type of both values
    const oldType = this.getValueType(oldData);
    const newType = this.getValueType(newData);

    // If types are different, it's a change
    if (oldType !== newType) {
      const changePath = path || 'root';
      if (!detectedChanges.has(changePath)) {
        detectedChanges.add(changePath);
        changes.push({
          path: changePath,
          oldValue: oldData,
          newValue: newData
        });
      }
      return changes;
    }

    // Handle based on type
    switch (oldType) {
      case 'string':
      case 'number':
      case 'boolean':
        if (oldData !== newData) {
          const changePath = path || 'root';
          if (!detectedChanges.has(changePath)) {
            detectedChanges.add(changePath);
            changes.push({
              path: changePath,
              oldValue: oldData,
              newValue: newData
            });
          }
        }
        break;

      case 'array': {
        // If arrays contain objects, treat the whole array as one value
        // to avoid showing "Array[1]->null" instead of the actual remaining items
        const containsObjects = oldData.some((i: any) => i && typeof i === 'object') ||
                                newData.some((i: any) => i && typeof i === 'object');

        if (containsObjects) {
          // Compare array-level: only report if something actually changed
          if (JSON.stringify(oldData) !== JSON.stringify(newData)) {
            const changePath = path || 'root';
            if (!detectedChanges.has(changePath)) {
              detectedChanges.add(changePath);
              changes.push({ path: changePath, oldValue: oldData, newValue: newData });
            }
          }
          break;
        }

        // For primitive arrays, recurse element-by-element
        const maxLength = Math.max(oldData.length, newData.length); // NOSONAR
        for (let i = 0; i < maxLength; i++) {
          const arrayPath = path ? `${path}->Array[${i}]` : `Array[${i}]`;

          if (i >= oldData.length) {
            // New element added
            if (!detectedChanges.has(arrayPath)) {
              detectedChanges.add(arrayPath);
              changes.push({ path: arrayPath, oldValue: undefined, newValue: newData[i] });
            }
          } else if (i >= newData.length) {
            // Element removed
            if (!detectedChanges.has(arrayPath)) {
              detectedChanges.add(arrayPath);
              changes.push({ path: arrayPath, oldValue: oldData[i], newValue: undefined });
            }
          } else {
            const nestedChanges = this.compareObjects(oldData[i], newData[i], arrayPath, detectedChanges);
            changes.push(...nestedChanges);
          }
        }
        break;
      }

      case 'object':
        // Get all unique keys from both objects
        const allKeys = new Set([...Object.keys(oldData), ...Object.keys(newData)]); // NOSONAR

        for (const key of allKeys) {
          const objectPath = path ? `${path}->${key}` : key;

          if (!(key in oldData)) {
            // New property added
            if (!detectedChanges.has(objectPath)) {
              detectedChanges.add(objectPath);
              changes.push({
                path: objectPath,
                oldValue: undefined,
                newValue: newData[key]
              });
            }
          } else if (!(key in newData)) {
            // Property removed
            if (!detectedChanges.has(objectPath)) {
              detectedChanges.add(objectPath);
              changes.push({
                path: objectPath,
                oldValue: oldData[key],
                newValue: undefined
              });
            }
          } else {
            // Recursively compare nested objects - backtracking will prevent duplicates
            const nestedChanges = this.compareObjects(oldData[key], newData[key], objectPath, detectedChanges);
            changes.push(...nestedChanges);
          }
        }
        break;
    }

    return changes;
  }

  /**
   * Determine the type of a value
   */
  private getValueType(value: any): string {
    if (value === null || value === undefined) {
      return 'null';
    }
    if (Array.isArray(value)) {
      return 'array';
    }
    if (typeof value === 'object') {
      return 'object';
    }
    return typeof value; // 'string', 'number', 'boolean', etc.
  }

  /**
   * Format value for display.
   * Renders the ACTUAL value (not a collapsed summary): primitives are shown as-is
   * and objects/arrays are serialised to their real JSON content so the audit trail
   * reflects exactly what was stored in old_data / new_data.
   */
  private formatValue(value: any): string {
    if (value === null || value === undefined) {
      return 'null';
    }
    if (typeof value === 'string') {
      return `"${value}"`;
    }
    if (typeof value === 'boolean') {
      return value.toString();
    }
    if (typeof value === 'number') {
      return value.toString();
    }
    if (Array.isArray(value) || typeof value === 'object') {
      // Show the actual object/array content so the audit trail reflects exactly
      // what was stored. Compact JSON renders consistently in both the point-wise
      // cells (white-space: pre-line collapses indentation) and the expanded trail;
      // fall back to String() if it can't be serialised (e.g. circular references).
      try {
        return JSON.stringify(value);
      } catch (e) { // NOSONAR
        return String(value);
      }
    }
    return String(value);
  }

  /**
   * Coerce a stored old_data / new_data value into a plain object.
   * These fields are `Mixed` on the backend, so they arrive either as a JSON
   * string (the .logs() diff path) or as an already-parsed object (addLogs
   * called with a JSON body). JSON.parse on an object yields "[object Object]"
   * and throws, which previously collapsed the whole row to NA — so handle
   * both shapes here.
   */
  private parseJSON(value: any): any {
    if (value === null || value === undefined) {
      return null;
    }
    if (typeof value === 'object') {
      return value;
    }
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch (e) {  // NOSONAR
        return null;
      }
    }
    return null;
  }

  /**
   * Safely format a date value for display. Guards against non-date values
   * (e.g. nested objects stored in request-body JSON) that would cause the
   * DatePipe to throw NG02311 (Unable to convert "[object Object]" into a date).
   */
  private safeFormatDate(value: any, format: string = 'yyyy-MM-dd HH:mm:ss'): string {
    if (value === null || value === undefined) return 'NA';
    // Only attempt date formatting on valid date-like primitives
    if (typeof value === 'string' || typeof value === 'number' || value instanceof Date) {
      return this.datePipe.transform(value, format) ?? String(value);
    }
    // value is an object, array, boolean, etc. — not a valid date
    return 'NA';
  }

  /**
   * Format module display to show main module and sub-module hierarchically
   * e.g., "Merchant Configuration > BIN Configuration"
   */
  private formatModuleDisplay(moduleName: string | undefined, moduleLabel: string | undefined): string {
    if (!moduleName) {
      return moduleLabel || 'NA';
    }
    if (!moduleLabel) {
      return moduleName;
    }
    // If they're the same, show only once
    if (moduleName === moduleLabel) {
      return moduleName;
    }
    // Otherwise show hierarchically: Main Module > Sub-Module
    return `${moduleName} > ${moduleLabel}`;
  }

  /**
   * Process activity data to find changes between old_data and new_data
   */
  private processDataChanges(oldData: any, newData: any, changes: DataChange[]): { old_data_val: string, new_data_val: string, updatedAt: string } {

    // Extract updatedAt from new_data (guard against it being an object)
    let updatedAt = 'NA';
    if (newData?.updatedAt) {
      updatedAt = this.safeFormatDate(newData.updatedAt);
    }

    // If both are null or empty, return NA
    if (!oldData && !newData) {
      return { old_data_val: 'NA', new_data_val: 'NA', updatedAt: 'NA' };
    }

    // Build identifier prefix from whichever object has the info (name, code, email, _id)
    const sourceData = newData || oldData || {};
    const identifierLines: string[] = [];
    const identifierKeys = ['name', 'code', 'email', '_id'];
    for (const key of identifierKeys) {
      if (sourceData[key] !== undefined && sourceData[key] !== null && sourceData[key] !== '') {
        identifierLines.push(`${key}->"${sourceData[key]}"`);
      }
    }

    // If no changes detected (the diff is computed once by the caller)
    if (changes.length === 0) {
      const identifierPrefix = identifierLines.join('\n');
      return {
        old_data_val: identifierPrefix || 'No changes',
        new_data_val: identifierPrefix || 'No changes',
        updatedAt
      };
    }

    // Format changes for display - point-wise (each change on new line)
    const oldValues: string[] = [...identifierLines];
    const newValues: string[] = [...identifierLines];

    changes.forEach(change => {
      oldValues.push(`${change.path}->${this.formatValue(change.oldValue)}`);
      newValues.push(`${change.path}->${this.formatValue(change.newValue)}`);
    });

    // Join with newline character for point-wise display
    return {
      old_data_val: oldValues.join('\n'),
      new_data_val: newValues.join('\n'),
      updatedAt
    };
  }

  /**
   * Build the per-row field-level audit trail (Field Name / Previous Value / Updated Value)
   * shown in the expandable row. Reuses the existing compareObjects diff, falling back to
   * changed_fields (new backend field) when the deep diff finds nothing to compare
   * (e.g. Login/Logout/Approve actions that don't carry old_data/new_data).
   */
  private buildExpandedList(activity: ActivityListData, oldData: any, newData: any, changes: DataChange[]): ExpandedTrailRow[] {
    if (changes.length > 0) {
      // Every entry from the deep diff is, by definition, a changed parameter.
      return changes.map(change => ({
        field_name: change.path,
        previous_value: this.formatValue(change.oldValue),
        updated_value: this.formatValue(change.newValue),
        changed: true
      }));
    }

    if (activity.changed_fields?.length) {
      // changed_fields is a flat list, so flag only the rows whose value actually differs.
      return activity.changed_fields.map(field => {
        const previous_value = this.formatValue(oldData?.[field]);
        const updated_value = this.formatValue(newData?.[field]);
        return {
          field_name: field,
          previous_value,
          updated_value,
          changed: previous_value !== updated_value
        };
      });
    }

    return [];
  }

  filterdata() {
    this.filtermodel.filters = {};

    // Handle date range filter 
    if (this.appliedFilters.dateRange?.start && this.appliedFilters.dateRange?.end) {
      // Convert DD/MM/YYYY to YYYY-MM-DD format
      const fromDate = this.convertDateFormat(this.appliedFilters.dateRange.start);
      const toDate = this.convertDateFormat(this.appliedFilters.dateRange.end);


      this.filtermodel.filters = {
        createdAt: {
          $gte: fromDate,
          $lte: toDate
        }
      };
    }

    if (this.filters.module_name !== "") {
      this.filtermodel.filters["module_name"] = "/" + this.filters.module_name + "/";
    }
    if (this.filters.user_role !== "") {
      // Filter by user_role_name server-side (backend now supports post-lookup filtering)
      this.filtermodel.filters["user_role_name"] = "/" + this.filters.user_role + "/";
    }
    if (this.filters.created_by_name !== "") {
      this.filtermodel.filters["created_by_name"] = "/" + this.filters.created_by_name + "/";
    }
    // Activity Type and Status are single-select dropdowns - send exact match (no "/regex/" wrapper)
    if (this.filters.action !== "") {
      this.filtermodel.filters["action"] = this.filters.action;
    }
    if (this.filters.status !== "") {
      this.filtermodel.filters["status"] = this.filters.status;
    }
    if (this.filters.merchant_id !== "") {
      this.filtermodel.filters["merchant_id"] = this.filters.merchant_id;
    }


    this.isLoading = true;
    this.apiService.post('/base/filter', this.filtermodel).subscribe({
      next: (res: any) => {
        this.initdone = true;
        this.isLoading = false;

        // Fix: Items are at the root level, not under data!
        this.items = res.items || res.data?.items || [];
        // Total is in pagination.totalItems
        this.paginator.total = res.pagination?.totalItems || res.status?.[0]?.count || 0;
        // Format created date for each item
        this.items.forEach(obj => {
          obj.createdAt = this.datePipe.transform(obj.createdAt, 'yyyy-MM-dd HH:mm:ss') || obj.createdAt; // NOSONAR
        });

        this.transformDataForDisplay();
        this.cd.detectChanges();
      },
      error: (error) => {
        console.error('Error fetching activity list data:', error);
        this.isLoading = false;
        this.cd.detectChanges();
      }
    });
  }

  transformDataForDisplay() {
    // Server-side filtering now handles all filters including user_role_name
    let itemsToTransform = this.items;

    this.tableData = itemsToTransform.map(activity => {
      // Parse old/new once and run the deep diff once, then reuse the result for
      // both the point-wise display values and the field-level expanded trail
      // (previously this parsed twice and diffed twice per row).
      const oldData = this.parseJSON(activity.old_data ?? '{}');
      const newData = this.parseJSON(activity.new_data ?? '{}');
      const diff = this.compareObjects(oldData, newData);

      const changes = this.processDataChanges(oldData, newData, diff);
      const expandedList = this.buildExpandedList(activity, oldData, newData, diff);

      return {
        ...activity,
        id: activity._id,
        user_name: activity.created_by_name || 'NA',
        role_name: activity.user_role_name || activity.user_role || 'NA',
        role_id: activity.user_role_name ? activity.user_role : '',
        module_name: activity.module_name || 'NA',
        module_display: this.formatModuleDisplay(activity.module_name, activity.module_label),
        merchant_display: activity.merchant_name || 'NA',
        // User Name cell: display name plus the actual login user id (email) when available
        created_by_name: activity.created_by_email
          ? `${activity.created_by_name || 'NA'} (${activity.created_by_email})`
          : (activity.created_by_name || 'NA'),
        // Role cell: user_role holds the role id; show the resolved name plus that id
        user_role: activity.user_role_name
          ? `${activity.user_role_name} (${activity.user_role})`
          : (activity.user_role || 'NA'),
        action: activity.action || 'NA',
        action_label: (activity.action || 'NA').replace(/_/g, ' '),
        action_description: activity.action_description || 'NA',
        status: activity.status || 'NA',
        ip: activity.ip || 'NA',
        user_agent: activity.user_agent || 'NA',
        old_data: activity.old_data || 'NA', // NOSONAR
        new_data: activity.new_data || 'NA', // NOSONAR
        old_data_val: changes.old_data_val,
        new_data_val: changes.new_data_val,
        updatedAt: changes.updatedAt, // Use updatedAt from new_data
        createdAt: activity.createdAt || 'NA',
        createdAt_short: activity.createdAt || 'NA',
        expandedList: expandedList.length > 0
          ? expandedList
          : [{ field_name: 'No field-level changes recorded', previous_value: '-', updated_value: '-', changed: false }]
      };
    });
  }

  onPageChange(event: any) {
    if (this.initdone) {
      // The pagination and the /base/filter backend are both 1-based — pass the
      // page through as-is. (Previously this sent page-1 (0-based), which made
      // page 2 re-fetch page 1's records and shifted every page after that.)
      this.filtermodel.page = event.page;
      this.filtermodel.pagesize = event.pageSize;
      this.paginator.page = event.page;
      this.paginator.pageSize = event.pageSize;
      this.filterdata();
    }
  }

  resetFilters() {
    this.filters.module_name = "";
    this.filters.action = "";
    this.filters.created_by_name = "";
    this.filters.user_role = "";
    this.filters.status = "";
    this.filters.merchant_id = "";
    this.appliedFilters = {};
    this.pillValues = {};
    // Reset pagination when resetting filters
    this.paginator.page = 1;
    this.filtermodel.page = 1;
    this.filterdata();
  }
}
