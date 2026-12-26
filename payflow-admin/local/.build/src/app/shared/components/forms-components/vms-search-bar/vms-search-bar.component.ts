import { Component, Input, ElementRef, OnInit, OnDestroy, input, output, viewChild, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subject, debounceTime, distinctUntilChanged } from 'rxjs';

export interface SearchSuggestion {
  id: string;
  text: string;
  category?: string;
  icon?: string;
  data?: any;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-search-bar',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-search-bar.component.html',
  styleUrls: ['./vms-search-bar.component.scss']
})
export class VmsSearchBarComponent implements OnInit, OnDestroy {
  readonly searchInput = viewChild.required<ElementRef<HTMLInputElement>>('searchInput');

  readonly placeholder = input<string>('Search...');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(value)] binding: onInput/selectSuggestion/clearSearch mutate this directly and emit valueChange.)
  @Input() value: string = '';
  readonly disabled = input<boolean>(false);
  readonly readonly = input<boolean>(false);
  readonly size = input<'sm' | 'md' | 'lg'>('md');
  readonly variant = input<'outline' | 'filled' | 'ghost'>('outline');
  readonly showSearchIcon = input<boolean>(true);
  readonly showClearButton = input<boolean>(true);
  readonly debounceTime = input<number>(300);
  /** When false, typing does not trigger a (debounced) search — only the search button or Enter does. */
  readonly searchOnType = input<boolean>(true);
  readonly minLength = input<number>(1);
  readonly maxLength = input<number>(100);
  readonly suggestions = input<SearchSuggestion[]>([]);
  readonly showSuggestions = input<boolean>(true);
  readonly highlightMatches = input<boolean>(true);
  readonly customClass = input<string>('');
  readonly autoFocus = input<boolean>(false);
  readonly clearOnEscape = input<boolean>(true);

  readonly search = output<string>(); //NOSONAR
  readonly valueChange = output<string>(); //NOSONAR
  readonly input = output<string>(); //NOSONAR
  readonly focus = output<void>(); //NOSONAR
  readonly blur = output<void>(); //NOSONAR
  readonly clear = output<void>(); //NOSONAR
  readonly suggestionSelect = output<SearchSuggestion>(); //NOSONAR

  isFocused: boolean = false;
  showSuggestionsList: boolean = false;
  activeSuggestionIndex: number = -1;
  
  private readonly searchSubject = new Subject<string>();
  private readonly destroy$ = new Subject<void>();
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    // Setup debounced search
    this.searchSubject
      .pipe(
        debounceTime(this.debounceTime()),
        distinctUntilChanged()
      )
      .subscribe(searchTerm => {
        if (searchTerm.length >= this.minLength() || searchTerm.length === 0) {
          this.search.emit(searchTerm);
        }
      });

    if (this.autoFocus()) {
      setTimeout(() => this.focusInput(), 0);
    }

    // Listen for escape key
    document.addEventListener('keydown', this.onDocumentKeydown.bind(this));
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
    document.removeEventListener('keydown', this.onDocumentKeydown.bind(this));
  }

  onInput(event: Event): void {
    const target = event.target as HTMLInputElement;
    this.value = target.value;
    this.valueChange.emit(this.value);
    this.input.emit(this.value);
    if (this.searchOnType()) {
      this.searchSubject.next(this.value);
    }
    
    this.showSuggestionsList = this.showSuggestions() && 
                               this.suggestions().length > 0 && 
                               this.value.length >= this.minLength();
    this.activeSuggestionIndex = -1;
  }

  onFocus(): void {
    this.isFocused = true;
    // TODO: The 'emit' function requires a mandatory void argument
    this.focus.emit();
    
    if (this.showSuggestions() && this.suggestions().length > 0 && this.value.length >= this.minLength()) {
      this.showSuggestionsList = true;
    }
  }

  onBlur(): void {
    // Delay to allow suggestion click to register
    setTimeout(() => {
      this.isFocused = false;
      this.showSuggestionsList = false;
      this.activeSuggestionIndex = -1;
      // TODO: The 'emit' function requires a mandatory void argument
      this.blur.emit();
      this.cdr.markForCheck();
    }, 150);
  }

  onKeydown(event: KeyboardEvent): void {
    // Enter always performs a search, even when the suggestions list is closed
    if (event.key === 'Enter' && !this.showSuggestionsList) {
      event.preventDefault();
      this.performSearch();
      return;
    }

    if (!this.showSuggestionsList) return;

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this.navigateSuggestions(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this.navigateSuggestions(-1);
        break;
      case 'Enter':
        event.preventDefault();
        if (this.activeSuggestionIndex >= 0) {
          this.selectSuggestion(this.suggestions()[this.activeSuggestionIndex]);
        } else {
          this.performSearch();
        }
        break;
      case 'Escape':
        event.preventDefault();
        this.hideSuggestions();
        if (this.clearOnEscape()) {
          this.clearSearch();
        }
        break;
    }
  }

  onDocumentKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && this.isFocused && this.clearOnEscape()) {
      this.clearSearch();
      this.cdr.markForCheck();
    }
  }

  navigateSuggestions(direction: number): void {
    const maxIndex = this.suggestions().length - 1;
    
    if (direction > 0) {
      this.activeSuggestionIndex = this.activeSuggestionIndex < maxIndex 
        ? this.activeSuggestionIndex + 1 
        : 0;
    } else {
      this.activeSuggestionIndex = this.activeSuggestionIndex > 0 
        ? this.activeSuggestionIndex - 1 
        : maxIndex;
    }
  }

  selectSuggestion(suggestion: SearchSuggestion): void {
    this.value = suggestion.text;
    this.valueChange.emit(this.value);
    this.hideSuggestions();
    this.suggestionSelect.emit(suggestion);
    this.searchSubject.next(this.value);
  }

  performSearch(): void {
    this.hideSuggestions();
    this.search.emit(this.value);
  }

  clearSearch(): void {
    this.value = '';
    this.valueChange.emit(this.value);
    this.hideSuggestions();
    // TODO: The 'emit' function requires a mandatory void argument
    this.clear.emit();
    if (this.searchOnType()) {
      this.searchSubject.next('');
    } else {
      // Clearing always resets the results, even when search-on-type is disabled
      this.search.emit('');
    }
    this.focusInput();
  }

  /** Clears the input without triggering a search — no `search`/`clear` emits, only `valueChange`. */
  clearSilently(): void {
    this.value = '';
    this.valueChange.emit(this.value);
    this.hideSuggestions();
  }

  focusInput(): void {
    const searchInput = this.searchInput();
    if (searchInput) {
      searchInput.nativeElement.focus();
    }
  }

  hideSuggestions(): void {
    this.showSuggestionsList = false;
    this.activeSuggestionIndex = -1;
  }

  getHighlightedText(text: string): string {
    if (!this.highlightMatches() || !this.value) {
      return text;
    }

    const regex = new RegExp(`(${this.escapeRegex(this.value)})`, 'gi');
    return text.replace(regex, '<mark>$1</mark>');
  }

  private escapeRegex(text: string): string {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  getSearchBarClasses(): string {
    const classes = [
      'vms-search-bar',
      `search-${this.size()}`,
      `search-${this.variant()}`,
      this.customClass()
    ].filter(Boolean);

    if (this.isFocused) {
      classes.push('search-focused');
    }

    if (this.disabled()) {
      classes.push('search-disabled');
    }

    if (this.readonly()) {
      classes.push('search-readonly');
    }

    return classes.join(' ');
  }

  getSuggestionClasses(index: number): string {
    const classes = ['suggestion-item'];
    
    if (index === this.activeSuggestionIndex) {
      classes.push('suggestion-active');
    }

    return classes.join(' ');
  }

  trackBySuggestion(index: number, suggestion: SearchSuggestion): string {
    return suggestion.id;
  }
}
