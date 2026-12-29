import { DestroyRef, Injectable, inject } from '@angular/core';
import { Subject } from 'rxjs';
import { Place, SectionId } from './places';

export interface SaveProblem {
  /** The section that was not saved. */
  section: SectionEdits;
  message: string;
  /** Set when one field is wrong: the page opens this place and goes to the field. */
  field?: Place;
}

export interface SectionOptions<T extends object> {
  id: SectionId;
  /** What the Save button would send of this section, as it is on screen. Live objects are fine. */
  read: () => T;
  /** Puts such a value back on screen. */
  write: (value: T) => void;
  /** Where the control for a changed value is. `path` is like `customer.refund_fees`. */
  place: Place | ((path: string) => Place);
  /** Loads the stored values again. It calls keep() when it starts and loaded() when it is done. */
  load: () => void;
  /** Sends the section, as its Save always did. */
  save: () => void;
  /** Extra clean-up after Discard, such as field errors. */
  reset?: () => void;
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Selects hold either the stored id or the whole picked option, number fields either "2" or 2, and a
 * missing value looks the same as an empty or switched-off one. None of these is an edit.
 */
function plain(value: unknown): unknown {
  if (isObject(value) && 'itemName' in value && 'id' in value) return plain(value['id']);
  if (value === undefined || value === null || value === false) return '';
  return typeof value === 'number' ? String(value) : value;
}

/** The paths at which two values differ. A list counts as one value. */
export function changedPaths(before: unknown, after: unknown, path: string[] = []): string[][] {
  const a = plain(before);
  const b = plain(after);
  if (a === b) return [];
  if (isObject(a) && isObject(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(key => changedPaths(a[key], b[key], [...path, key]));
  }
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    return a.some((item, i) => changedPaths(item, b[i]).length) ? [path] : [];
  }
  return [path];
}

const valueAt = (from: unknown, path: string[]): unknown => path.reduce<unknown>((at, key) => (at as Json | undefined)?.[key], from);

function put(into: Json, path: string[], value: unknown): void {
  let at = into;
  for (const key of path.slice(0, -1)) at = (isObject(at[key]) ? at[key] : (at[key] = {})) as Json;
  at[path[path.length - 1]] = value;
}

/** Knows what is stored, so it can tell what the user changed, take it back, or carry it over a reload. */
export class SectionEdits<T extends object = object> {
  private stored?: T;
  private sent?: T;
  private kept: { path: string[]; value: unknown }[] = [];
  /** The last load did not work, so the values on screen may not be the stored ones. */
  loadFailed = false;
  /** An answer is on its way, so what is on screen may be out of date. */
  loading = false;

  constructor(private readonly options: SectionOptions<T>, private readonly page: MerchantEdits | null) {}

  get id(): SectionId {
    return this.options.id;
  }

  /** False until the stored values were loaded once. Until then nothing counts as a change. */
  get ready(): boolean {
    return this.stored !== undefined;
  }

  private get paths(): string[][] {
    return this.stored ? changedPaths(this.stored, this.options.read()) : [];
  }

  get changed(): boolean {
    return this.paths.length > 0;
  }

  /** Where the unsaved changes are. */
  get places(): Place[] {
    return [...new Set(this.paths.map(path => this.placeOf(path.join('.'))))];
  }

  private placeOf(path: string): Place {
    const { place } = this.options;
    return typeof place === 'function' ? place(path) : place;
  }

  /** Call first in every load: what the user changed is put back when the answer is in. */
  keep(): void {
    this.loading = true;
    const now = this.options.read();
    this.kept = this.paths.map(path => ({ path, value: structuredClone(valueAt(now, path)) }));
  }

  /** Call when a load has filled the screen. `stored` replaces values that do not come from the server. */
  loaded(stored: Partial<T> = {}): void {
    this.stored = structuredClone({ ...this.options.read(), ...stored });
    this.loadFailed = false;
    this.loading = false;
    if (this.kept.length) {
      const merged = structuredClone(this.options.read());
      for (const { path, value } of this.kept) put(merged as Json, path, value);
      this.options.write(merged);
    }
    this.page?.loaded$.next(this as unknown as SectionEdits);
  }

  /** Call when a load did not work. */
  notLoaded(): void {
    this.loadFailed = true;
    this.loading = false;
    this.page?.loaded$.next(this as unknown as SectionEdits);
  }

  /** Call when a save is sent while the fields can still be edited. */
  sending(): void {
    this.sent = structuredClone(this.options.read());
  }

  /** Call when the server accepted what is on screen. Other changed sections then load what is stored now. */
  saved(): void {
    this.kept = [];
    this.stored = this.sent ?? structuredClone(this.options.read());
    this.sent = undefined;
    this.page?.saved$.next(this as unknown as SectionEdits);
  }

  /** Call after something was stored at once, outside Save, that other sections also hold. */
  storedElsewhere(): void {
    this.page?.saved$.next(this as unknown as SectionEdits);
  }

  /** Call when a save did not work. For a wrong field, give its path or place, and the page opens it. */
  failed(message: string, where?: { path: string } | { place: Place }): void {
    this.sent = undefined;
    const field = where && ('place' in where ? where.place : this.placeOf(where.path));
    this.page?.failed$.next({ section: this as unknown as SectionEdits, message, field });
  }

  discard(): void {
    if (!this.stored) return;
    this.kept = [];
    this.options.write(structuredClone(this.stored));
    this.options.reset?.();
  }

  save(): void {
    this.options.save();
  }

  reload(): void {
    this.options.load();
  }
}

/** The unsaved changes of the whole page. Provided by the merchant page; sections also work without it. */
@Injectable()
export class MerchantEdits {
  readonly saved$ = new Subject<SectionEdits>();
  readonly failed$ = new Subject<SaveProblem>();
  /** After every load, also one that did not work (`loadFailed`). */
  readonly loaded$ = new Subject<SectionEdits>();
  readonly sections = new Set<SectionEdits>();

  add(section: SectionEdits): void {
    this.sections.add(section);
  }

  remove(section: SectionEdits): void {
    this.sections.delete(section);
  }

  get changed(): SectionEdits[] {
    return [...this.sections].filter(section => section.changed);
  }
}

/** Joins a section to the page. Use it as a field initialiser. */
export function sectionEdits<T extends object>(options: SectionOptions<T>): SectionEdits<T> {
  const page = inject(MerchantEdits, { optional: true });
  const edits = new SectionEdits<T>(options, page);
  if (page) {
    const section = edits as unknown as SectionEdits;
    page.add(section);
    inject(DestroyRef).onDestroy(() => page.remove(section));
  }
  return edits;
}
