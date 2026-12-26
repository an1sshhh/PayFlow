import { Observable, catchError, forkJoin, map, of } from 'rxjs';

import { VmsSelectOption } from '../shared/components/forms-components/vms-select/vms-select.component';
import { ApiService } from '../shared/services/api.service';

/**
 * Status dropdown options, same source and grouping as the Transactions page: the distinct order
 * `status` values actually in use. Spellings that differ only by case or spacing are listed once, and
 * the option id carries every raw spelling, '|'-joined, because the filter matches exactly.
 */
export function loadStatusOptions(api: ApiService, apiUrl: string, day: string): Observable<VmsSelectOption[]> {
  return forkJoin({
    used: api.post(`${apiUrl}/base/filter/status/count/statistics`, {}).pipe(catchError(() => of(null))),
    all: api.post(`${apiUrl}/base/dashboard/filter-options`, { fromDate: day, toDate: day }).pipe(catchError(() => of(null))),
  }).pipe(
    map(({ used, all }: any) => {
      const rows: any[] = Array.isArray(used) ? used : (used?.data || []);
      const known: any[] = all?.data?.statuses || [];
      const raw = [...known.map((o: any) => o.value), ...rows.map((r: any) => r._id)]
        .filter((v): v is string => typeof v === 'string' && v.trim() !== '');
      const groups = new Map<string, { label: string; variants: string[] }>();
      raw.forEach(v => {
        const key = v.trim().toUpperCase();
        const g = groups.get(key) ?? { label: v.trim(), variants: [] };
        if (!g.variants.includes(v)) g.variants.push(v);
        groups.set(key, g);
      });
      return [...groups.values()]
        .map(g => ({ id: g.variants.join('|'), itemName: g.label }))
        .sort((a, b) => a.itemName.localeCompare(b.itemName));
    }),
  );
}

/** The `status` filter value for the selected dropdown options. */
export function statusKeysOf(selected: VmsSelectOption[]): string {
  return selected.map(o => String(o.id)).join('|');
}
