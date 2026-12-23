import { DOCUMENT } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  OnDestroy,
  effect,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';

import { uniqueId } from '../../../utils/object.util';
import { PfButtonComponent } from '../../forms-components/pf-button/pf-button.component';
import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';

/**
 * Modal confirmation. Usually opened through DialogService (`await dialog.confirm({...})`),
 * which the root component renders; use the component directly when the dialog must show a
 * running state (`busy`).
 *
 *   <pf-confirmation-dialog [open]="confirmOpen()" title="Revoke API key"
 *     message="Requests using this key will fail at once." confirmLabel="Revoke" tone="warning"
 *     [busy]="revoking()" (confirmed)="revoke()" (cancelled)="confirmOpen.set(false)">
 *   </pf-confirmation-dialog>
 */
@Component({
  selector: 'pf-confirmation-dialog',
  standalone: true,
  imports: [PfButtonComponent, PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-confirmation-dialog.component.html',
  styleUrls: ['./pf-confirmation-dialog.component.scss'],
})
export class PfConfirmationDialogComponent implements OnDestroy {
  readonly open = input<boolean>(false);
  readonly title = input<string>('Are you sure?');
  readonly message = input<string>('');
  readonly confirmLabel = input<string>('Confirm');
  readonly cancelLabel = input<string>('Cancel');
  /** `warning` for destructive or irreversible actions. */
  readonly tone = input<'primary' | 'warning'>('primary');
  readonly icon = input<IconName>('help-circle');
  readonly busy = input<boolean>(false);

  readonly confirmed = output<void>();
  readonly cancelled = output<void>();

  private readonly document = inject(DOCUMENT);
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  protected readonly titleId = uniqueId('pf-dialog-title');
  protected readonly messageId = uniqueId('pf-dialog-message');
  private previousFocus: HTMLElement | null = null;

  constructor() {
    effect(() => {
      if (this.open()) {
        this.previousFocus = this.document.activeElement as HTMLElement | null;
        setTimeout(() => {
          const cancel = this.dialog()?.nativeElement.querySelector<HTMLButtonElement>(
            '.pf-dialog__actions button',
          );
          cancel?.focus();
        }, 0);
      } else {
        this.restoreFocus();
      }
    });
  }

  ngOnDestroy(): void {
    // DialogService removes the component instead of setting open to false.
    this.restoreFocus();
  }

  protected cancel(): void {
    if (!this.busy()) {
      this.cancelled.emit();
    }
  }

  protected confirm(): void {
    if (!this.busy()) {
      this.confirmed.emit();
    }
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      this.cancel();
      return;
    }
    if (event.key === 'Tab') {
      this.trapFocus(event);
    }
  }

  private restoreFocus(): void {
    const target = this.previousFocus;
    this.previousFocus = null;
    if (target && target.isConnected && typeof target.focus === 'function') {
      target.focus();
    }
  }

  /** Keeps Tab and Shift+Tab inside the dialog (it is modal). */
  private trapFocus(event: KeyboardEvent): void {
    const panel = this.dialog()?.nativeElement;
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
