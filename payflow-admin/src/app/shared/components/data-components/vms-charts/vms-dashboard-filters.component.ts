import { Component, ElementRef, HostListener, input, output, ChangeDetectionStrategy } from '@angular/core';


export interface FilterDropdownOption {
  label: string;
  value: string;
  selected?: boolean;
}

export interface DashboardFilter {
  label: string;
  type: 'dropdown' | 'date' | 'button';
  options?: FilterDropdownOption[];
  value?: string;
  placeholder?: string;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-dashboard-filters',
  standalone: true,
  imports: [],
  templateUrl: './vms-dashboard-filters.component.html',
  styleUrls: ['./vms-dashboard-filters.component.scss']
})
export class VmsDashboardFiltersComponent {
  readonly title = input<string>('');
  readonly filters = input<DashboardFilter[]>([]);
  readonly showExport = input<boolean>(true);

  readonly filterChange = output<{
    filterIndex: number;
    value: string;
}>();
  readonly exportClick = output<void>();

  openDropdownIndex: number | null = null;

  constructor(private readonly elementRef: ElementRef) {}

  /**
   * Collapse the open Duration dropdown when the user clicks anywhere
   * outside this component. Without this, the dropdown stays open and can
   * overlap other UI (e.g. the profile dropdown). See VP-2867.
   */
  @HostListener('document:click', ['$event'])
  onDocumentClick(event: Event): void {
    if (this.openDropdownIndex === null) { return; }
    if (!this.elementRef.nativeElement.contains(event.target as Node)) {
      this.openDropdownIndex = null;
    }
  }

  @HostListener('document:keydown.escape')
  onEscapeKey(): void {
    this.openDropdownIndex = null;
  }

  toggleDropdown(index: number): void {
    this.openDropdownIndex = this.openDropdownIndex === index ? null : index;
  }

  selectOption(filterIndex: number, option: FilterDropdownOption): void {
    const filter = this.filters()[filterIndex];
    if (filter.options) {
      filter.options.forEach(opt => opt.selected = false);
      option.selected = true;
      filter.value = option.value;
    }
    this.openDropdownIndex = null;
    this.filterChange.emit({ filterIndex, value: option.value });
  }

  onExport(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.exportClick.emit();
  }

  getSelectedLabel(filter: DashboardFilter): string {
    if (filter.options) {
      const selected = filter.options.find(opt => opt.selected);
      return selected ? selected.label : filter.placeholder || filter.label; // NOSONAR
    }
    return filter.value || filter.placeholder || filter.label; // NOSONAR
  }
}
