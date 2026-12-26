import { Observable, map, retry } from 'rxjs';

import { VmsSelectOption } from '../shared/components/forms-components/vms-select/vms-select.component';
import { ApiService } from '../shared/services/api.service';

/**
 * Terminal Name dropdown options, same source and grouping as the Transactions page: several
 * terminal records can share a name (e.g. "Default"), so each name is listed once and its id
 * carries every api_key, '|'-joined. Names with no api_key can't be filtered on and are skipped.
 */
export function loadTerminalOptions(api: ApiService, apiUrl: string): Observable<VmsSelectOption[]> {
  return api.post(`${apiUrl}/base/filter/terminal/options`, {}).pipe(
    retry({ count: 2, delay: 1500 }),
    map((res: any) => {
      const items: any[] = Array.isArray(res) ? res : (res?.data || []);
      const byName = new Map<string, { name: string; keys: string[] }>();
      items.forEach((t: any) => {
        const name = String(t.name ?? '').trim() || 'Default';
        const entry = byName.get(name.toUpperCase()) ?? { name, keys: [] };
        if (t.api_key && !entry.keys.includes(t.api_key)) entry.keys.push(t.api_key);
        byName.set(name.toUpperCase(), entry);
      });
      return [...byName.values()]
        .filter(e => e.keys.length > 0)
        .map(e => ({ id: e.keys.join('|'), itemName: e.name }));
    }),
  );
}

/** The `terminal_keys` filter value for the selected dropdown options. */
export function terminalKeysOf(selected: VmsSelectOption[]): string {
  return selected.map(o => String(o.id)).join('|');
}
