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

export type PfModalSize = 'small' | 'medium' | 'large' | 'fullscreen';

/**
 * Centred dialog for add / edit forms, detail views and result popups.
 *
 *   <pf-modal [(open)]="editOpen" title="Edit Webhook" size="medium" (closed)="onClosed()">
 *     <form id="webhook-form" [formGroup]="form" (ngSubmit)="save()"> ... </form>
 *     <div pfModalFooter>
 *       <pf-button label="Cancel" variant="ghost" (clicked)="editOpen.set(false)"></pf-button>
 *       <pf-button label="Save" type="submit" form="webhook-form" [loading]="saving()"></pf-button>
 *     </div>
 *   </pf-modal>
 *
 * Sizes: small 420px, medium 640px, large 960px, fullscreen (full width at 390px for all).
 * Escape, the close button and (unless `closeOnBackdrop` is false) the backdrop close it when
 * `closable`; `busy` blocks closing while a request runs. Focus is trapped inside and returned
 * on close; the page behind does not scroll. Modals can be stacked (the later one is on top).
 */
@Component({
  selector: 'pf-modal',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-modal.component.html',
  styleUrls: ['./pf-modal.component.scss'],
})
export class PfModalComponent {
  readonly open = model<boolean>(false);
  readonly title = input<string>('');
  readonly size = input<PfModalSize>('medium');
  readonly closable = input<boolean>(true);
  readonly closeOnBackdrop = input<boolean>(true);
  /** Vertically centred; otherwise the dialog sits near the top of the screen. */
  readonly centered = input<boolean>(false);
  /** While true the modal cannot be closed (a save is running). */
  readonly busy = input<boolean>(false);

  /** Emits after the user closed the modal (Escape, close button, backdrop). */
  readonly closed = output<void>();

  private readonly document = inject(DOCUMENT);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  protected readonly titleId = uniqueId('pf-modal-title');
  protected readonly panelClass = computed(() => `pf-modal__panel pf-modal__panel--${this.size()}`);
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

  /** Closes the modal (ignored while busy or not closable). */
  close(): void {
    if (!this.open() || this.busy() || !this.closable()) {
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

  private lock(): void {
    if (this.locked) {
      return;
    }
    this.locked = true;
    lockPageScroll(this.document);
  }

  private unlock(): void {
    if (!this.locked) {
      return;
    }
    this.locked = false;
    unlockPageScroll(this.document);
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
      event.preventDefault();
      panel.focus();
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
