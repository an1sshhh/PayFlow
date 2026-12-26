import { Component, Input, ElementRef, forwardRef, TemplateRef, OnDestroy, ViewContainerRef, AfterViewChecked, input, output, viewChild, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { NG_VALUE_ACCESSOR, ControlValueAccessor, FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { Overlay, OverlayRef, OverlayPositionBuilder } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';

export interface VmsSelectOption {
  id: any;
  itemName: string;
  image?: string; // Optional image URL
  priority?: boolean; // If true, this option will appear at the top
  group?: string; // Optional group name for grouping options
}

export interface VmsSelectGroup {
  name: string;
  options: VmsSelectOption[];
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-select',
  templateUrl: './vms-select.component.html',
  styleUrls: ['./vms-select.component.scss'],
  standalone: true,
  imports: [CommonModule, FormsModule],
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => VmsSelectComponent),
      multi: true
    }
  ]
})

export class VmsSelectComponent implements ControlValueAccessor, OnDestroy, AfterViewChecked {
  private lastTriggerHeight: number = 0;

  ngAfterViewChecked() {
    // Check if dropdown is open and triggerRef is available
    const triggerRef = this.triggerRef();
    if (this.dropdownOpen && triggerRef) {
      const currentHeight = triggerRef.nativeElement.offsetHeight;
      if (this.lastTriggerHeight !== currentHeight) {
        this.lastTriggerHeight = currentHeight;
        this.updateDropdownPosition();
      }
    }
  }

  private updateDropdownPosition() {
    if (this.overlayRef) {
      // Use setTimeout to ensure DOM has been updated
      setTimeout(() => {
        if (this.overlayRef) {
          this.overlayRef.updatePosition();
        }
      }, 0);
    }
  }
  readonly options = input<VmsSelectOption[]>([]);
  readonly multiple = input<boolean>(false);
  readonly placeholder = input<string>('Select');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ControlValueAccessor: selected is mutated internally via writeValue()
  //  and while the user picks options, so it cannot be a read-only signal input.)
  @Input() selected: any[] | any = this.multiple() ? [] : null; //NOSONAR
  readonly maxVisibleChips = input<number>(); // Optional
  /**
   * If true, when maxVisibleChips is exceeded, chips will be cut (single line, last chip truncated).
   * If false, chips will wrap to new lines even if maxVisibleChips is exceeded.
   */
  readonly cutChipsWhenOverflow = input<boolean>(false);
  readonly showSearch = input<boolean>(false);
  readonly enableCheckAll = input<boolean>(false);
  /**
   * If true, when all options are selected, show 'All selected' instead of chips.
   */
  readonly selectAllText = input<boolean>(false);
  /**
   * If set, limits the number of selections in multi-select mode. Other options are disabled after limit is reached.
   */
  readonly limitSelection = input<number>();
  /**
   * If true, options with priority flag will be shown at the top of the list.
   */
  readonly showPriorityItemsFirst = input<boolean>(false);
  /**
   * Label to show above priority items section (e.g., "Top Currency", "Popular Countries")
   */
  readonly prioritySectionLabel = input<string>();
  /**
   * If true, the select component will be disabled and no interactions will be allowed.
   */
  readonly disabled = input<boolean>(false);
  /**
   * Internal flag for ControlValueAccessor's setDisabledState.
   */
  private isControlDisabled: boolean = false;

  /**
   * Returns true if the component should be disabled (either via @Input or form control).
   */
  get isDisabled(): boolean {
    return this.disabled() || this.isControlDisabled;
  }

  readonly enableGrouping = input<boolean>(false);
  /**
   * If true, group headers will be shown even when they have no options (after filtering)
   */
  readonly showEmptyGroups = input<boolean>(false);
  readonly label = input<string>('');
  readonly required = input<boolean>(false);
  readonly errorMessage = input<string>('');
  readonly tooltip = input<string>('');
  readonly width = input<string>('350px'); // Dynamic width with default value

  readonly selectionChange = output<any>();

  readonly triggerRef = viewChild.required<ElementRef>('trigger');
  readonly dropdownTemplate = viewChild.required<TemplateRef<any>>('dropdownTemplate');

  searchTerm: string = '';
  dropdownOpen: boolean = false;

  private overlayRef: OverlayRef | null = null;
  private onChange: any = () => { };
  private onTouched: any = () => { };
  private readonly cdr = inject(ChangeDetectorRef);

  constructor(
    private readonly overlay: Overlay,
    private readonly overlayPositionBuilder: OverlayPositionBuilder,
    private readonly viewContainerRef: ViewContainerRef
  ) { }

  toggleDropdown() {
    if (this.isDisabled) return;

    if (this.dropdownOpen) {
      this.closeDropdown();
    } else {
      this.openDropdown();
    }
  }

  openDropdown() {
    if (this.overlayRef) {
      return;
    }

    // Each opening starts with the full list: a search typed the last time
    // the dropdown was open is not kept.
    this.searchTerm = '';

    const positionStrategy = this.overlayPositionBuilder
      .flexibleConnectedTo(this.triggerRef())
      .withPositions([
        {
          originX: 'start',
          originY: 'bottom',
          overlayX: 'start',
          overlayY: 'top',
          offsetY: 2
        },
        {
          originX: 'start',
          originY: 'top',
          overlayX: 'start',
          overlayY: 'bottom',
          offsetY: -2
        }
      ])
      .withPush(false);

    this.overlayRef = this.overlay.create({
      positionStrategy,
      scrollStrategy: this.overlay.scrollStrategies.reposition(),
      // No backdrop: a full-screen backdrop swallows wheel/touch events, so the
      // page could not be scrolled while the dropdown was open.
      hasBackdrop: false,
      width: this.triggerRef().nativeElement.offsetWidth
    });

    const templatePortal = new TemplatePortal(this.dropdownTemplate(), this.viewContainerRef);
    this.overlayRef.attach(templatePortal);

    // Close on a click anywhere outside the dropdown. A click on the trigger is
    // left to toggleDropdown(), otherwise it would close here and reopen there.
    this.overlayRef.outsidePointerEvents().subscribe((event) => {
      if (this.triggerRef().nativeElement.contains(event.target as Node)) {
        return;
      }
      this.closeDropdown();
      this.onTouched();
      this.cdr.markForCheck();
    });

    // Keep the dropdown attached to its trigger while the page scrolls. Capture
    // phase, because the page scrolls inside a layout container and element
    // scroll events do not bubble.
    document.addEventListener('scroll', this.repositionOnScroll, true);

    // Store initial height
    this.lastTriggerHeight = this.triggerRef().nativeElement.offsetHeight;
    this.dropdownOpen = true;
  }

  private readonly repositionOnScroll = (event: Event): void => {
    if (!this.overlayRef) {
      return;
    }
    // Scrolling the option list itself does not move the trigger.
    if (this.overlayRef.overlayElement.contains(event.target as Node)) {
      return;
    }
    this.overlayRef.updatePosition();
  };

  closeDropdown() {
    if (typeof document !== 'undefined') {
      document.removeEventListener('scroll', this.repositionOnScroll, true);
    }
    if (this.overlayRef) {
      // Add closing animation class
      const dropdownElement = this.overlayRef.overlayElement.querySelector('.vms-select-dropdown');
      if (dropdownElement) {
        dropdownElement.classList.add('closing');
        // Wait for animation to complete before disposing
        setTimeout(() => {
          if (this.overlayRef) {
            this.overlayRef.dispose();
            this.overlayRef = null;
          }
        }, 150); // Slightly less than animation duration for smoother feel
      } else {
        this.overlayRef.dispose();
        this.overlayRef = null;
      }
    }
    this.dropdownOpen = false;
    // With OnPush, closing from a non-template path (selecting an option emits
    // selectionChange → parent handlers run, but no event fires in THIS view)
    // would otherwise leave the stale `dropdown-open`/`dropdown-active` classes
    // on the trigger — arrow stuck rotated up and border highlighted.
    this.cdr.markForCheck();
  }

  ngOnDestroy() {
    this.closeDropdown();
  }

  /**
   * Handle checkbox click specifically to ensure dropdown stays open in multi-select mode
   */
  onCheckboxClick(event: Event, option: VmsSelectOption) {
    event.stopPropagation();

    if (this.isDisabled || this.isOptionDisabled(option)) return;

    // Use setTimeout to ensure the checkbox state change is processed after the DOM update
    setTimeout(() => {
      this.selectOption(option);
      this.cdr.markForCheck();
    }, 0);
  }

  /**
   * Handle option div click - ensures proper behavior for both single and multi-select
   */
  onOptionClick(event: Event, option: VmsSelectOption) {
    event.stopPropagation(); // Prevent event from bubbling up to document click handler

    if (this.isDisabled || this.isOptionDisabled(option)) return;

    // For multi-select, we want to keep the dropdown open
    // For single-select, we want to close it
    this.selectOption(option);
  }

  get filteredOptions(): VmsSelectOption[] {
    let options = this.options();

    // Apply search filter
    if (this.searchTerm) {
      options = options.filter(opt =>
        opt.itemName.toLowerCase().includes(this.searchTerm.toLowerCase())
      );
    }

    // Sort by priority only if enabled
    if (this.showPriorityItemsFirst()) {
      options = options.sort((a, b) => {
        // Priority items first
        if (a.priority && !b.priority) return -1;
        if (!a.priority && b.priority) return 1;
        // Maintain original order for items with same priority status
        return 0;
      });
    }
    // If showPriorityItemsFirst is false, maintain original order (no sorting)

    return options;
  }

  get priorityOptions(): VmsSelectOption[] {
    return this.filteredOptions.filter(opt => opt.priority);
  }

  get regularOptions(): VmsSelectOption[] {
    return this.filteredOptions.filter(opt => !opt.priority);
  }

  get showPrioritySection(): boolean {
    return this.showPriorityItemsFirst() && this.priorityOptions.length > 0;
  }

  get showSeparator(): boolean {
    return this.showPrioritySection && this.regularOptions.length > 0;
  }

  selectOption(option: VmsSelectOption) {
    if (this.isDisabled) return; // Prevent selection when disabled

    if (this.multiple()) {
      if (!this.selected) this.selected = [];

      // Use strict equality and ensure we're comparing the right types
      const idx = this.selected.findIndex((v: any) => String(v.id) === String(option.id));

      if (idx > -1) {
        // Option is already selected, remove it
        this.selected.splice(idx, 1);
      } else {
        // Option is not selected, add it
        this.selected.push({ id: option.id, itemName: option.itemName });
      }

      this.selectionChange.emit([...this.selected]);
      this.onChange([...this.selected]);
      // Update dropdown position after selection change
      this.updateDropdownPosition();
    } else {
      this.selected = { id: option.id, itemName: option.itemName };
      this.selectionChange.emit(this.selected);
      this.onChange(this.selected);
      // Close dropdown for single select
      this.closeDropdown();
    }
  }

  writeValue(value: any): void {
    this.selected = this.normalizeValue(value);
    this.cdr.markForCheck();
  }

  /**
   * Normalize input value to ensure it's in the new object format
   * Handles backward compatibility for old format (just IDs)
   */
  private normalizeValue(value: any): any {
    if (value === null || value === undefined) return value;

    const multiple = this.multiple();
    if (multiple && Array.isArray(value)) {
      return value.map(item => this.normalizeItem(item));
    } else if (!multiple) {
      // For single select, if an array is passed, take the first item
      if (Array.isArray(value) && value.length > 0) {
        return this.normalizeItem(value[0]);
      }
      return this.normalizeItem(value);
    }

    return value;
  }

  /**
   * Normalize a single item to object format
   */
  private normalizeItem(item: any): any {
    if (item === null || item === undefined) return item;

    // If it's already an object with id and itemName, return as is
    if (typeof item === 'object' && item.id !== undefined && item.itemName) {
      return item;
    }

    // If it's just an ID, find the corresponding option and create object
    const searchId = (item && item.id !== undefined) ? item.id : item;
    const foundOption = this.options().find(opt => String(opt.id) === String(searchId));
    if (foundOption) {
      return { id: foundOption.id, itemName: foundOption.itemName };
    }

    // If option not found but we have an object with id, preserve it
    if (typeof item === 'object' && item.id !== undefined) {
      return { id: item.id, itemName: item.itemName || '' };
    }

    // If it's just a primitive value (old format), create object
    return { id: item, itemName: '' };
  }
  registerOnChange(fn: any): void {
    this.onChange = fn;
  }
  registerOnTouched(fn: any): void {
    this.onTouched = fn;
  }
  setDisabledState?(isDisabled: boolean): void {
    this.isControlDisabled = isDisabled;
    this.cdr.markForCheck();
  }

  isSelected(option: VmsSelectOption): boolean {
    if (this.multiple()) {
      if (!Array.isArray(this.selected) || this.selected.length === 0) return false;
      return this.selected.some((item: any) => {
        // Use strict equality for boolean values, loose equality for others
        if (typeof item.id === 'boolean' && typeof option.id === 'boolean') {
          return item.id === option.id;
        }
        return String(item.id) === String(option.id);
      });
    }
    if (!this.selected) return false;
    
    // Use strict equality for boolean values, loose equality for others
    if (typeof this.selected.id === 'boolean' && typeof option.id === 'boolean') {
      return this.selected.id === option.id;
    }
    return String(this.selected.id) === String(option.id);
  }

  clearSearch() {
    this.searchTerm = '';
  }

  getSingleSelectedLabel(): string {
    if (!this.selected) return this.placeholder();
    if (this.selected.itemName) {
      return this.selected.itemName;
    }
    // Fallback for backward compatibility
    const found = this.options().find(opt => opt.id == this.selected.id);
    return found ? found.itemName : this.placeholder();
  }

  getMultiSelectedLabels(): string {
    if (!this.selected?.length) return this.placeholder();
    return this.selected
      .map((val: any) => {
        if (val.itemName) {
          return val.itemName;
        }
        // Fallback for backward compatibility
        const found = this.options().find(opt => opt.id == val.id);
        return found ? found.itemName : '';
      })
      .filter((itemName: any) => !!itemName)
      .join(', ');
  }

  removeSelectedValue(value: any) {
    if (this.isDisabled) return; // Prevent removal when disabled

    if (this.multiple() && Array.isArray(this.selected)) {
      this.selected = this.selected.filter((v: any) => String(v.id) !== String(value.id));
      this.selectionChange.emit([...this.selected]);
      this.onChange([...this.selected]);
      // Update dropdown position after removing selection
      this.updateDropdownPosition();
    }
  }

  getLabelForValue(val: any): string {
    if (val?.itemName) {
      return val.itemName;
    }
    // Fallback for backward compatibility
    const found = this.options().find(opt => opt.id == (val.id || val));
    return found ? found.itemName : '';
  }

  getImageForValue(val: any): string | undefined {
    if (val?.id) {
      const found = this.options().find(opt => opt.id == val.id);
      return found ? found.image : undefined;
    }
    // Fallback for backward compatibility
    const found = this.options().find(opt => opt.id == val);
    return found ? found.image : undefined;
  }

  getVisibleChips(): unknown[] {
    if (!this.multiple() || !Array.isArray(this.selected)) return [];
    const maxVisibleChips = this.maxVisibleChips();
    if (!maxVisibleChips || maxVisibleChips < 1) {
      return this.selected;
    }
    return this.selected.slice(0, maxVisibleChips);
  }

  getShowExtraChip(): boolean {
    const maxVisibleChips = this.maxVisibleChips();
    return !!(this.multiple() && Array.isArray(this.selected) && maxVisibleChips && maxVisibleChips > 0 && this.selected.length > maxVisibleChips);
  }
  getExtraChipCount(): number {
    if (!this.multiple() || !Array.isArray(this.selected)) return 0;
    const maxVisibleChips = this.maxVisibleChips();
    if (!maxVisibleChips || maxVisibleChips < 1) {
      return 0;
    }
    return this.selected.length > maxVisibleChips ? this.selected.length - maxVisibleChips : 0;
  }

  getShouldCutChips(): boolean {
    return this.getShowExtraChip() && this.cutChipsWhenOverflow();
  }
  isAllSelected(): boolean {
    if (!this.multiple() || !Array.isArray(this.selected)) return false;
    const filteredIds = this.filteredOptions.map(opt => String(opt.id));
    const selectedIds = this.selected.map((item: any) => String(item.id));
    return filteredIds.length > 0 && filteredIds.every(val => selectedIds.includes(val));
  }

  toggleSelectAll(event: Event) {
    event.stopPropagation();
    if (!this.multiple() || this.isDisabled) return; // Prevent toggle when disabled

    if (!Array.isArray(this.selected)) this.selected = [];
    const filteredOptions = this.filteredOptions;
    const selectedIds = this.selected.map((item: any) => String(item.id));

    if (this.isAllSelected()) {
      // Deselect all filtered
      const filteredIds = filteredOptions.map(opt => String(opt.id));
      this.selected = this.selected.filter((item: any) => !filteredIds.some((id: string) => id === String(item.id)));
    } else {
      // Select all filtered
      const newSelected = [...this.selected];
      filteredOptions.forEach(option => {
        if (!selectedIds.some((id: string) => id === String(option.id))) {
          newSelected.push({ id: option.id, itemName: option.itemName });
        }
      });
      this.selected = newSelected;
    }
    this.selectionChange.emit([...this.selected]);
    this.onChange([...this.selected]);
    // Update dropdown position after select all/deselect all
    this.updateDropdownPosition();
  }

  showAllSelectedText(): boolean {
    if (!this.multiple() || !this.selectAllText()) return false;
    const options = this.options();
    if (!Array.isArray(this.selected) || !options?.length) return false;
    return this.selected.length === options.length;
  }

  isOptionDisabled(option: VmsSelectOption): boolean {
    if (this.isDisabled) return true;
    const limitSelection = this.limitSelection();
    if (!this.multiple() || !limitSelection) return false;
    if (!Array.isArray(this.selected)) return false;
    // Option is disabled if limit reached and this option is not already selected
    const selectedIds = this.selected.map((item) => String((item as VmsSelectOption).id));
    return this.selected.length >= limitSelection && !selectedIds.some((id: string) => id === String(option.id));
  }

  /**
   * Check if options data is available for all selected values
   * This prevents showing empty chips when data is patched before options are loaded
   */
  hasLabelsForSelectedValues(): boolean | undefined {
    if (!this.selected) return true;

    if (this.multiple() && Array.isArray(this.selected)) {
      return this.selected.every(val => {
        if (val?.itemName) return true;
        // Fallback for backward compatibility
        const found = this.options().find(opt => opt.id == (val.id || val));
        return found && !!found.itemName;
      });
    } else {
      if (this.selected?.itemName) return true;
      // Fallback for backward compatibility
      const found = this.options().find(opt => opt.id == (this.selected.id || this.selected));
      return found && !!found.itemName;
    }
  }

  /**
   * Get visible chips only if labels are available for all selected values
   */
  getVisibleChipsWithLabels(): unknown[] {
    if (!this.hasLabelsForSelectedValues()) return [];
    return this.getVisibleChips();
  }

  /**
   * Check if we should show chips (only when labels are available)
   */
  shouldShowChips(): boolean {
    return this.multiple() &&
      this.selected?.length &&
      !this.showAllSelectedText() &&
      this.hasLabelsForSelectedValues();
  }

  /**
   * Get single selected label only if option data is available
   */
  getSingleSelectedLabelWithCheck(): string {
    if (!this.selected) return this.placeholder();
    if (!this.hasLabelsForSelectedValues()) return this.placeholder();
    return this.getSingleSelectedLabel();
  }

  onImageLoad(event: Event) {
    const img = event.target as HTMLImageElement;
    img.classList.add('loaded');
  }

  /**
   * Get grouped options for display
   */
  get groupedOptions(): VmsSelectGroup[] {
    if (!this.enableGrouping()) return [];

    const filtered = this.filteredOptions;
    const groups: { [key: string]: VmsSelectOption[] } = {};

    // Group options by their group property
    filtered.forEach(option => {
      const groupName = option.group ?? 'Other';
      if (!groups[groupName]) {
        groups[groupName] = [];
      }
      groups[groupName].push(option);
    });

    // Convert to array and sort groups alphabetically
    return Object.keys(groups)
      .sort() // NOSONAR
      .map(groupName => ({
        name: groupName,
        options: groups[groupName]
      }))
      .filter(group => this.showEmptyGroups() || group.options.length > 0);
  }

  /**
   * Check if we should show grouped view
   */
  get shouldShowGroupedView(): boolean {
    return this.enableGrouping() && this.groupedOptions.length > 0;
  }

  /**
   * Check if we should show ungrouped view (when grouping is disabled or no groups exist)
   */
  get shouldShowUngroupedView(): boolean {
    return !this.enableGrouping() || (!this.shouldShowGroupedView && !this.showPriorityItemsFirst());
  }

  getContainerStyles(): { [key: string]: string } {
    return {
      width: this.width()
    };
  }
}