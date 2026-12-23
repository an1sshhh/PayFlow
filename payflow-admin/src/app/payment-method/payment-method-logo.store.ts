import { Signal, signal } from '@angular/core';
import { Observable, Subscription } from 'rxjs';

/** What the store needs from a row: its id, whether it has a logo and a version key. */
export interface LogoRow {
  id: string;
  hasLogo: boolean;
  /** Changes when the record changes (updatedAt): a new value fetches the logo again. */
  updatedAt: string;
}

export interface LogoUrlApi {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

/**
 * Logos of the rows on screen as object URLs. The logo endpoint needs the bearer token, so the
 * image is fetched as a blob through ApiService (`load(id)`) and shown with an object URL.
 * `sync(rows)` fetches the missing ones and revokes the URLs of rows no longer shown;
 * `destroy()` revokes everything (call it from the component's DestroyRef). A failed fetch
 * leaves the row without a logo (the placeholder icon).
 */
export class PaymentMethodLogoStore {
  private readonly state = signal<Readonly<Record<string, string>>>({});
  private readonly versions = new Map<string, string>();
  private readonly requests = new Map<string, Subscription>();
  private destroyed = false;

  /** Row id -> object URL. */
  readonly urls: Signal<Readonly<Record<string, string>>> = this.state.asReadonly();

  constructor(
    private readonly load: (id: string) => Observable<Blob>,
    private readonly urlApi: LogoUrlApi = URL,
  ) {}

  url(id: string): string {
    return this.state()[id] ?? '';
  }

  sync(rows: readonly LogoRow[]): void {
    if (this.destroyed) {
      return;
    }
    const wanted = new Map(rows.filter((row) => row.hasLogo).map((row) => [row.id, row.updatedAt]));
    for (const id of [...this.versions.keys()]) {
      if (wanted.get(id) !== this.versions.get(id)) {
        this.drop(id);
      }
    }
    for (const [id, version] of wanted) {
      if (this.versions.has(id)) {
        continue;
      }
      this.versions.set(id, version);
      const subscription = this.load(id).subscribe({
        next: (blob) => {
          this.requests.delete(id);
          if (this.versions.get(id) !== version || this.destroyed) {
            return;
          }
          const url = this.urlApi.createObjectURL(blob);
          this.state.update((urls) => ({ ...urls, [id]: url }));
        },
        error: () => this.requests.delete(id),
      });
      if (!subscription.closed) {
        this.requests.set(id, subscription);
      }
    }
  }

  /** Forgets every logo (after a logo upload / removal the list is synced again). */
  clear(): void {
    for (const id of [...this.versions.keys()]) {
      this.drop(id);
    }
  }

  destroy(): void {
    this.clear();
    this.destroyed = true;
  }

  private drop(id: string): void {
    this.requests.get(id)?.unsubscribe();
    this.requests.delete(id);
    this.versions.delete(id);
    const url = this.state()[id];
    if (url) {
      this.urlApi.revokeObjectURL(url);
      this.state.update((urls) => {
        const copy = { ...urls };
        delete copy[id];
        return copy;
      });
    }
  }
}
