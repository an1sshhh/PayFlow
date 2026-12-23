import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

import { ToasterService } from '../../../services/toaster.service';
import { PfIconComponent } from '../pf-icon/pf-icon.component';

/**
 * Copies a value to the clipboard (ids, API key and webhook secrets, request ids).
 *
 *   <pf-copy-button [value]="payment.id"></pf-copy-button>                  icon only
 *   <pf-copy-button [value]="secret" label="Copy secret" [toast]="true"></pf-copy-button>
 */
@Component({
  selector: 'pf-copy-button',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-copy-button.component.html',
  styleUrls: ['./pf-copy-button.component.scss'],
})
export class PfCopyButtonComponent {
  readonly value = input.required<string | null>();
  /** Visible text; icon only when empty. */
  readonly label = input<string>('');
  /** What is copied, for the accessible name ("Copy payment id"). */
  readonly subject = input<string>('value');
  /** Also announce the copy in the snackbar. */
  readonly toast = input<boolean>(false);
  readonly size = input<'sm' | 'md'>('sm');

  readonly copied = output<string>();

  private readonly toaster = inject(ToasterService);
  protected readonly done = signal(false);
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      if (this.timer !== null) {
        clearTimeout(this.timer);
      }
    });
  }

  protected async copy(event: MouseEvent): Promise<void> {
    event.stopPropagation();
    const value = this.value();
    if (!value) {
      return;
    }
    const ok = await this.writeClipboard(value);
    if (!ok) {
      this.toaster.warning('Copy failed. Select the text and copy it manually.');
      return;
    }
    this.done.set(true);
    this.copied.emit(value);
    if (this.toast()) {
      this.toaster.success('Copied to clipboard');
    }
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => this.done.set(false), 1600);
  }

  private async writeClipboard(value: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch {
      // Fall back to the selection API below (non-secure contexts).
    }
    try {
      const area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
}
