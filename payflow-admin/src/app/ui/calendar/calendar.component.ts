import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, Injector, input, linkedSignal, output, signal } from '@angular/core';
import { PfIconComponent } from '../icon/icon.component';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const YEARS_SHOWN = 12;

type View = 'days' | 'months' | 'years';

interface Cell {
  date: Date;
  key: string;
  text: string;
  /** Read out instead of the short text. */
  label: string;
  blocked: boolean;
  current: boolean;
  start: boolean;
  end: boolean;
  between: boolean;
}

/** A day grid, with month and year grids behind the title. Internal to the date controls. */
@Component({
  selector: 'pf-calendar',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './calendar.component.html',
  styleUrl: './calendar.component.scss',
})
export class PfCalendarComponent {
  /** The picked day, or the first day of a range. */
  readonly start = input<Date | null>(null);
  /** The last day of a range. */
  readonly end = input<Date | null>(null);
  /** Tints the days up to the pointer while the last day is still to be picked. */
  readonly range = input(false);
  readonly min = input<Date | null>(null);
  readonly max = input<Date | null>(null);

  readonly picked = output<Date>();

  protected readonly weekdays = WEEKDAYS;
  protected readonly view = signal<View>('days');
  /** The one cell the Tab key reaches. The arrow keys move it, and the grid follows. */
  protected readonly cursor = linkedSignal(() => this.clamp(day(this.end() ?? this.start() ?? new Date())));
  private readonly pointed = signal<Date | null>(null);

  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);

  protected readonly title = computed(() => {
    const cursor = this.cursor();
    if (this.view() === 'days') return `${MONTHS[cursor.getMonth()]} ${cursor.getFullYear()}`;
    if (this.view() === 'months') return `${cursor.getFullYear()}`;
    const first = firstYear(cursor);
    return `${first} to ${first + YEARS_SHOWN - 1}`;
  });

  /** Empty cells before the 1st, so it lands under its weekday. */
  protected readonly lead = computed(() => Array.from({ length: new Date(this.cursor().getFullYear(), this.cursor().getMonth(), 1).getDay() }));

  protected readonly cells = computed<Cell[]>(() => {
    const cursor = this.cursor();
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const view = this.view();
    if (view === 'days') {
      const count = new Date(year, month + 1, 0).getDate();
      return Array.from({ length: count }, (_, i) => this.dayCell(new Date(year, month, i + 1)));
    }
    return Array.from({ length: 12 }, (_, i) => {
      const date = view === 'months' ? new Date(year, i, 1) : new Date(firstYear(cursor) + i, 0, 1);
      const last = view === 'months' ? new Date(year, i + 1, 0) : new Date(date.getFullYear(), 11, 31);
      const start = this.start();
      const chosen = !!start && start >= date && day(start) <= last;
      const text = view === 'months' ? MONTHS[i].slice(0, 3) : `${date.getFullYear()}`;
      return {
        date,
        key: `${view}-${text}`,
        text,
        label: view === 'months' ? `${MONTHS[i]} ${year}` : text,
        blocked: this.isBefore(last) || this.isAfter(date),
        current: view === 'months' ? i === month : date.getFullYear() === year,
        start: chosen,
        end: chosen,
        between: false,
      };
    });
  });

  protected readonly canGoBack = computed(() => !this.isBefore(new Date(this.pageStart(0).getTime() - 1)));
  protected readonly canGoForward = computed(() => !this.isAfter(this.pageStart(1)));

  /** Focuses the current cell. Call it when the calendar opens. */
  focusCursor(): void {
    this.host.querySelector<HTMLElement>('.cell[tabindex="0"]')?.focus({ preventScroll: true });
  }

  protected turnPage(step: number): void {
    const months = this.view() === 'days' ? 1 : this.view() === 'months' ? 12 : 12 * YEARS_SHOWN;
    this.cursor.set(this.clamp(addMonths(this.cursor(), step * months)));
  }

  protected switchView(): void {
    this.view.update(view => (view === 'days' ? 'years' : 'days'));
    this.focusAfterRender();
  }

  protected pick(cell: Cell): void {
    if (cell.blocked) return;
    const view = this.view();
    if (view === 'days') {
      this.cursor.set(cell.date);
      this.picked.emit(cell.date);
      return;
    }
    // Keep the day and, for a year, the month.
    const cursor = this.cursor();
    const months =
      view === 'years'
        ? (cell.date.getFullYear() - cursor.getFullYear()) * 12
        : cell.date.getMonth() - cursor.getMonth();
    this.cursor.set(this.clamp(addMonths(cursor, months)));
    this.view.set(view === 'years' ? 'months' : 'days');
    this.focusAfterRender();
  }

  protected point(date: Date | null): void {
    this.pointed.set(date);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const to = this.target(event);
    if (!to) return;
    event.preventDefault();
    this.cursor.set(this.clamp(to));
    this.focusAfterRender();
  }

  /** Where a key moves the cursor, or null when the key is not ours. */
  private target({ key, shiftKey }: KeyboardEvent): Date | null {
    const cursor = this.cursor();
    const days = this.view() === 'days';
    // One cell along, one row down, one page on.
    const move = (amount: number) => (days ? addDays(cursor, amount) : addMonths(cursor, amount * (this.view() === 'months' ? 1 : 12)));
    const row = days ? 7 : 3;
    const page = (amount: number) => (days ? addMonths(cursor, amount * (shiftKey ? 12 : 1)) : move(amount * 12));
    switch (key) {
      case 'ArrowLeft':
        return move(-1);
      case 'ArrowRight':
        return move(1);
      case 'ArrowUp':
        return move(-row);
      case 'ArrowDown':
        return move(row);
      case 'PageUp':
        return page(-1);
      case 'PageDown':
        return page(1);
      case 'Home':
        return days ? addDays(cursor, -cursor.getDay()) : null;
      case 'End':
        return days ? addDays(cursor, 6 - cursor.getDay()) : null;
      default:
        return null;
    }
  }

  private dayCell(date: Date): Cell {
    const start = this.start() && day(this.start()!);
    const pointed = this.range() && this.start() && !this.end() ? this.pointed() : null;
    const end = this.end() ? day(this.end()!) : pointed && start && pointed > start ? pointed : null;
    const at = (other: Date | null) => !!other && other.getTime() === date.getTime();
    return {
      date,
      key: `${date.getMonth()}-${date.getDate()}`,
      text: `${date.getDate()}`,
      label: `${WEEKDAYS[date.getDay()]} ${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`,
      blocked: this.isBefore(date) || this.isAfter(date),
      current: at(day(new Date())),
      start: at(start),
      end: at(this.end() ? end : null),
      between: !!start && !!end && date >= start && date <= end,
    };
  }

  protected isCursor(cell: Cell): boolean {
    return this.view() === 'days' ? cell.date.getTime() === this.cursor().getTime() : cell.current;
  }

  /** First day of this page, or of the one `offset` pages on. */
  private pageStart(offset: number): Date {
    const cursor = this.cursor();
    const year = cursor.getFullYear();
    if (this.view() === 'days') return new Date(year, cursor.getMonth() + offset, 1);
    if (this.view() === 'months') return new Date(year + offset, 0, 1);
    return new Date(firstYear(cursor) + offset * YEARS_SHOWN, 0, 1);
  }

  private isBefore(date: Date): boolean {
    const min = this.min();
    return !!min && day(date) < day(min);
  }

  private isAfter(date: Date): boolean {
    const max = this.max();
    return !!max && day(date) > day(max);
  }

  private clamp(date: Date): Date {
    if (this.isAfter(date)) return day(this.max()!);
    if (this.isBefore(date)) return day(this.min()!);
    return date;
  }

  private focusAfterRender(): void {
    afterNextRender(() => this.focusCursor(), { injector: this.injector });
  }
}

/** The same day at local midnight. */
export function day(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, amount: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + amount);
}

/** Stays in the target month: 31 January plus one month is 28 or 29 February. */
function addMonths(date: Date, amount: number): Date {
  const last = new Date(date.getFullYear(), date.getMonth() + amount + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + amount, Math.min(date.getDate(), last));
}

function firstYear(date: Date): number {
  return date.getFullYear() - (date.getFullYear() % YEARS_SHOWN);
}
