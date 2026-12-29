import { NgClass } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, Input, OnInit, computed, inject, DestroyRef, input, output, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Subject, debounceTime, filter } from 'rxjs';
import { PfIconComponent } from '../icon/icon.component';

export interface SearchSuggestion {
  id: string;
  text: string;
  category?: string;
  /** A pf-icon name. */
  icon?: string;
  data?: unknown;
}

/** How long blur waits, so a press on a suggestion still counts. */
const BLUR_DELAY = 150;

let nextId = 0;

/**
 * Search box above a list. Searches while typing, after a pause, and at once on Enter or
 * on the magnifier.
 *
 *   <pf-search-bar placeholder="Search by name" [(value)]="filters.name" (search)="onNameSearch($event)" />
 */
@Component({
  selector: 'pf-search-bar',
  standalone: true,
  imports: [NgClass, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './search-bar.component.html',
  styleUrl: './search-bar.component.scss',
  host: { '(document:keydown.escape)': 'onEscape()' },
})
export class PfSearchBarComponent implements OnInit {
  readonly placeholder = input<string>('Search...');
  readonly disabled = input<boolean>(false);
  readonly readonly = input<boolean>(false);
  readonly size = input<'sm' | 'md' | 'lg'>('md');
  readonly variant = input<'outline' | 'filled' | 'ghost'>('outline');
  readonly showSearchIcon = input<boolean>(true);
  readonly showClearButton = input<boolean>(true);
  /** Milliseconds. Read once, when the component starts. */
  readonly debounceTime = input<number>(300);
  /** Off: only Enter and the magnifier search. */
  readonly searchOnType = input<boolean>(true);
  /** Shorter text is not searched while typing. An empty box always is, to reset the list. */
  readonly minLength = input<number>(1);
  readonly maxLength = input<number>(100);
  readonly suggestions = input<SearchSuggestion[]>([]);
  readonly showSuggestions = input<boolean>(true);
  readonly highlightMatches = input<boolean>(true);
  readonly customClass = input<string>('');
  readonly autoFocus = input<boolean>(false);
  readonly clearOnEscape = input<boolean>(true);

  // Pages bind these names.
  /* eslint-disable @angular-eslint/no-output-native */
  readonly search = output<string>();
  readonly input = output<string>();
  readonly focus = output<void>();
  readonly blur = output<void>();
  /* eslint-enable @angular-eslint/no-output-native */
  readonly valueChange = output<string>();
  readonly clear = output<void>();
  readonly suggestionSelect = output<SearchSuggestion>();

  private readonly box = viewChild.required<ElementRef<HTMLInputElement>>('box');
  private readonly destroyed = inject(DestroyRef);
  private readonly typed = new Subject<string>();
  private readonly text = signal('');
  /** The text the last pause ended on. Forgotten when the page changes the box, so the same text searches again. */
  private lastTyped: string | null = null;
  private isFocused = false;
  private blurTimer?: ReturnType<typeof setTimeout>;

  protected readonly id = `pf-search-bar-${++nextId}`;
  protected readonly isListOpen = signal(false);
  protected readonly activeIndex = signal(-1);

  @Input()
  get value(): string {
    return this.text();
  }
  set value(value: string) {
    if ((value ?? '') !== this.text()) this.lastTyped = null;
    this.text.set(value ?? '');
  }

  /** Each suggestion's text, cut around the part that matches. */
  protected readonly shownSuggestions = computed(() =>
    this.suggestions().map(suggestion => {
      const at = this.highlightMatches() && this.text() ? suggestion.text.toLowerCase().indexOf(this.text().toLowerCase()) : -1;
      const end = at < 0 ? 0 : at + this.text().length;
      return {
        suggestion,
        before: suggestion.text.slice(0, Math.max(at, 0)),
        match: at < 0 ? '' : suggestion.text.slice(at, end),
        after: suggestion.text.slice(end),
      };
    }),
  );

  constructor() {
    this.destroyed.onDestroy(() => clearTimeout(this.blurTimer));
  }

  ngOnInit(): void {
    this.typed
      .pipe(debounceTime(this.debounceTime()), filter(text => text !== this.lastTyped), takeUntilDestroyed(this.destroyed))
      .subscribe(text => {
        this.lastTyped = text;
        if (!text.length || text.length >= this.minLength()) this.search.emit(text);
      });
    if (this.autoFocus()) setTimeout(() => this.focusInput());
  }

  performSearch(): void {
    this.closeList();
    this.search.emit(this.value);
  }

  clearSearch(): void {
    this.clearSilently();
    this.clear.emit();
    // Emptying the box always resets the results, even when typing does not search.
    if (this.searchOnType()) this.typed.next('');
    else this.search.emit('');
    this.focusInput();
  }

  /** Empties the box without searching. Only valueChange fires. */
  clearSilently(): void {
    if (this.text()) this.lastTyped = null;
    this.setText('');
    this.closeList();
  }

  focusInput(): void {
    this.box().nativeElement.focus();
  }

  protected onInput(event: Event): void {
    this.setText((event.target as HTMLInputElement).value);
    this.input.emit(this.value);
    if (this.searchOnType()) this.typed.next(this.value);
    this.activeIndex.set(-1);
    this.isListOpen.set(this.hasSuggestions());
  }

  protected onFocus(): void {
    clearTimeout(this.blurTimer);
    this.isFocused = true;
    this.focus.emit();
    if (this.hasSuggestions()) this.isListOpen.set(true);
  }

  protected onBlur(): void {
    this.blurTimer = setTimeout(() => {
      this.isFocused = false;
      this.closeList();
      this.blur.emit();
    }, BLUR_DELAY);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      const active = this.isListOpen() ? this.suggestions()[this.activeIndex()] : undefined;
      if (active) this.selectSuggestion(active);
      else this.performSearch();
    } else if (this.isListOpen() && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const count = this.suggestions().length;
      const next = this.activeIndex() + (event.key === 'ArrowDown' ? 1 : -1);
      this.activeIndex.set(next < 0 ? count - 1 : next % count);
    }
  }

  protected onEscape(): void {
    if (!this.isFocused) return;
    this.closeList();
    if (this.clearOnEscape()) this.clearSearch();
  }

  protected selectSuggestion(suggestion: SearchSuggestion): void {
    this.setText(suggestion.text);
    this.closeList();
    this.suggestionSelect.emit(suggestion);
    this.typed.next(this.value);
  }

  private setText(text: string): void {
    this.text.set(text);
    this.valueChange.emit(text);
  }

  private hasSuggestions(): boolean {
    return this.showSuggestions() && this.suggestions().length > 0 && this.value.length >= this.minLength();
  }

  private closeList(): void {
    this.isListOpen.set(false);
    this.activeIndex.set(-1);
  }
}
