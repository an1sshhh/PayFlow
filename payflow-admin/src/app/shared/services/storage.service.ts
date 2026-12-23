import { Injectable } from '@angular/core';

/** Keys used by the panel. Everything is namespaced with `payflow.` in the browser storage. */
export const StorageKeys = {
  ACCESS_TOKEN: 'access_token',
  REFRESH_TOKEN: 'refresh_token',
  SELECTED_MERCHANT: 'selected_merchant',
  SIDEBAR_COLLAPSED: 'sidebar_collapsed',
} as const;

export type StorageArea = 'local' | 'session';

/**
 * Thin, typed wrapper around localStorage / sessionStorage. Values are stored as JSON.
 * Falls back to an in-memory map when the browser storage is unavailable (private mode,
 * disabled storage), so callers never have to handle exceptions.
 */
@Injectable({ providedIn: 'root' })
export class StorageService {
  private readonly prefix = 'payflow.';
  private readonly memory = new Map<string, string>();

  get<T>(key: string, area: StorageArea = 'local'): T | null {
    const raw = this.read(this.prefix + key, area);
    if (raw === null) {
      return null;
    }
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  set<T>(key: string, value: T, area: StorageArea = 'local'): void {
    const fullKey = this.prefix + key;
    const raw = JSON.stringify(value);
    const storage = this.resolve(area);
    if (storage) {
      try {
        storage.setItem(fullKey, raw);
        return;
      } catch {
        // Quota exceeded or storage blocked: keep the value in memory instead.
      }
    }
    this.memory.set(`${area}:${fullKey}`, raw);
  }

  remove(key: string, area: StorageArea = 'local'): void {
    const fullKey = this.prefix + key;
    const storage = this.resolve(area);
    if (storage) {
      try {
        storage.removeItem(fullKey);
      } catch {
        // Nothing to do: the in-memory copy is removed below.
      }
    }
    this.memory.delete(`${area}:${fullKey}`);
  }

  has(key: string, area: StorageArea = 'local'): boolean {
    return this.read(this.prefix + key, area) !== null;
  }

  /** Removes every key written by the panel in both storage areas. */
  clear(): void {
    for (const area of ['local', 'session'] as const) {
      const storage = this.resolve(area);
      if (!storage) {
        continue;
      }
      try {
        const keys: string[] = [];
        for (let index = 0; index < storage.length; index += 1) {
          const key = storage.key(index);
          if (key && key.startsWith(this.prefix)) {
            keys.push(key);
          }
        }
        keys.forEach((key) => storage.removeItem(key));
      } catch {
        // Storage blocked: only the in-memory copy exists.
      }
    }
    this.memory.clear();
  }

  private read(fullKey: string, area: StorageArea): string | null {
    const storage = this.resolve(area);
    if (storage) {
      try {
        const value = storage.getItem(fullKey);
        if (value !== null) {
          return value;
        }
      } catch {
        // Fall through to the in-memory copy.
      }
    }
    return this.memory.get(`${area}:${fullKey}`) ?? null;
  }

  private resolve(area: StorageArea): Storage | null {
    try {
      if (typeof window === 'undefined') {
        return null;
      }
      return area === 'local' ? window.localStorage : window.sessionStorage;
    } catch {
      return null;
    }
  }
}
