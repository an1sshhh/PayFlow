export interface DropdownItem {
  id: string | number;
  itemName: string | number;
}

export interface FilterList {
  label: string;
  key: string;
  icon?: string;
  config?: {
    get?: string;
    enableSearch?: boolean;
    isMulti?: boolean;
    type?: 'select' | 'date';
    maxDate?: Date;
    minDate?: Date;
    range?: boolean;
    allowSameDateRange?: boolean;
  };
  data: DropdownItem[];
}

/** Both ends as DD/MM/YYYY; a single day has the same start and end. */
export interface DateFilterValue {
  start: string;
  end: string;
}

/** One filter's value: a list when `isMulti`, otherwise one item or a date range; null when unset. */
export type FilterValue = DropdownItem[] | DropdownItem | DateFilterValue | null;

export const blankValue = (item: FilterList): FilterValue => (item.config?.isMulti ? [] : null);

export const hasValue = (value: FilterValue | undefined): boolean => (Array.isArray(value) ? value.length > 0 : !!value);

/** Endpoints disagree on `id` or `Id` and `itemName` or `name`. */
export function filterOptions(item: FilterList): DropdownItem[] {
  if (!Array.isArray(item.data)) return [];
  type Raw = Partial<DropdownItem & { Id: DropdownItem['id']; name: string }> | null;
  return item.data.map((raw: Raw) => ({ id: raw?.id ?? raw?.Id ?? 0, itemName: raw?.itemName || raw?.name || '' }));
}
