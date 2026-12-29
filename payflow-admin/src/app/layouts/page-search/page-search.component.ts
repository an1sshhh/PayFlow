import { A11yModule } from '@angular/cdk/a11y';
import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import { PfIconComponent } from '../../ui/icon/icon.component';
import { MenuItem, menuPages, searchPages } from '../nav';

/**
 * Jumps to a page of the user's own menu. The menu, the bar on phones and Ctrl or Cmd K open it. It only
 * looks through the menu it is given and asks the server nothing.
 */
@Component({
  selector: 'app-page-search',
  standalone: true,
  imports: [A11yModule, PfIconComponent],
  templateUrl: './page-search.component.html',
  styleUrl: './page-search.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:keydown)': 'onShortcut($event)' },
})
export class PageSearchComponent {
  readonly menu = input.required<readonly MenuItem[]>();
  /** The user chose a page and the router is on its way there. */
  readonly picked = output<void>();

  protected readonly open = signal(false);
  protected readonly query = signal('');
  protected readonly results = computed(() => searchPages(this.pages(), this.query()));
  /** The highlighted row. A new search starts again at the best match. */
  protected readonly active = linkedSignal({ source: this.results, computation: () => 0 });

  private readonly pages = computed(() => menuPages(this.menu()));
  private readonly router = inject(Router);
  private readonly changes = inject(ChangeDetectorRef);
  private readonly host: HTMLElement = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly field = viewChild<ElementRef<HTMLInputElement>>('field');
  /** Gets the focus back. */
  private opener: HTMLElement | null = null;

  /** `opener` is for a caller whose own button is about to disappear. */
  show(opener = document.activeElement as HTMLElement | null): void {
    if (this.open()) return;
    this.opener = opener;
    this.open.set(true);
    // The dialog has to be there before it can take focus, and iOS shows its keyboard only within the tap.
    this.changes.detectChanges();
    this.field()?.nativeElement.focus();
  }

  protected onType(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
  }

  protected onKey(event: KeyboardEvent): void {
    if (event.isComposing) return;
    const last = this.results().length - 1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = this.active() + (event.key === 'ArrowDown' ? 1 : -1);
      this.highlight(next > last ? 0 : next < 0 ? Math.max(last, 0) : next);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.pick(this.active());
    }
  }

  /** Marked as handled, so the drawer and the account menu leave this Escape alone. */
  protected onEscape(event: Event): void {
    event.preventDefault();
    this.close();
  }

  protected pick(index: number): void {
    const page = this.results()[index];
    if (!page) return;
    this.close();
    void this.router.navigateByUrl(page.route);
    this.picked.emit();
  }

  protected close(): void {
    this.open.set(false);
    this.query.set('');
    this.opener?.focus({ preventScroll: true });
    this.opener = null;
  }

  protected onShortcut(event: KeyboardEvent): void {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
    event.preventDefault();
    // A dialog, this one included, or the open menu lies over the page.
    if (this.host.closest('[inert]') || document.querySelector('[aria-modal="true"]')) return;
    this.show();
  }

  private highlight(index: number): void {
    this.active.set(index);
    this.host.querySelectorAll('[role=option]')[index]?.scrollIntoView({ block: 'nearest' });
  }
}
