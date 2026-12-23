import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  model,
  output,
  viewChild,
} from '@angular/core';

import { uniqueId } from '../../../utils/object.util';
import { lockPageScroll, unlockPageScroll } from '../scroll-lock';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';

/**
 * Side panel for create / edit forms and quick detail views.
 *
 *   <pf-drawer [(open)]="drawerOpen" title="New routing rule" size="lg" (closed)="onClosed()">
 *     <form [formGroup]="form" id="rule-form" (ngSubmit)="save()"> ... </form>
 *     <div drawer-footer>
 *       <pf-button label="Cancel" variant="ghost" (clicked)="drawerOpen.set(false)"></pf-button>
 *       <pf-button label="Save rule" type="submit" form="rule-form" [loading]="saving()"></pf-button>
 *     </div>
 *   </pf-drawer>
 *
 * Closes on Escape, on the close button and (unless `closeOnBackdrop` is false) on the
 * backdrop; `busy` blocks closing while a request runs. Focus moves into the panel on open and
 * back to the previously focused element on close; the page behind does not scroll.
 */
@Component({
  selector: 'pf-drawer',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-drawer.component.html',
  styleUrls: ['./pf-drawer.component.scss'],
})
export class PfDrawerComponent {
  readonly open = model<boolean>(false);
  readonly title = input<string>('');
  readonly subtitle = input<string>('');
  /** sm 420px, md 560px, lg 720px, xl 960px (full width on mobile). */
  readonly size = input<'sm' | 'md' | 'lg' | 'xl'>('md');
  readonly closeOnBackdrop = input<boolean>(true);
  /** While true the drawer cannot be closed (a save is running). */
  readonly busy = input<boolean>(false);

  /** Emits after the drawer was closed by the user. */
  readonly closed = output<void>();

  private readonly document = inject(DOCUMENT);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  protected readonly titleId = uniqueId('pf-drawer-title');
  protected readonly subtitleId = uniqueId('pf-drawer-subtitle');
  protected readonly widthClass = computed(() => `pf-drawer__panel--${this.size()}`);
  private previousFocus: HTMLElement | null = null;
  private locked = false;

  constructor() {
    effect(() => {
      if (this.open()) {
        this.previousFocus = this.document.activeElement as HTMLElement | null;
        this.lock();
        setTimeout(() => this.panel()?.nativeElement.focus(), 0);
      } else {
        this.unlock();
        if (this.previousFocus && typeof this.previousFocus.focus === 'function') {
          this.previousFocus.focus();
        }
        this.previousFocus = null;
      }
    });
    inject(DestroyRef).onDestroy(() => this.unlock());
  }

  private lock(): void {
    if (!this.locked) {
      this.locked = true;
      lockPageScroll(this.document);
    }
  }

  private unlock(): void {
    if (this.locked) {
      this.locked = false;
      unlockPageScroll(this.document);
    }
  }

  close(): void {
    if (this.busy() || !this.open()) {
      return;
    }
    this.open.set(false);
    this.closed.emit();
  }

  protected onBackdrop(): void {
    if (this.closeOnBackdrop()) {
      this.close();
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      this.close();
      return;
    }
    if (event.key === 'Tab') {
      this.trapFocus(event);
    }
  }

  private trapFocus(event: KeyboardEvent): void {
    const panel = this.panel()?.nativeElement;
    if (!panel) {
      return;
    }
    const focusable = Array.from(
      panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
    if (focusable.length === 0) {
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = this.document.activeElement;
    if (event.shiftKey && (active === first || active === panel)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
