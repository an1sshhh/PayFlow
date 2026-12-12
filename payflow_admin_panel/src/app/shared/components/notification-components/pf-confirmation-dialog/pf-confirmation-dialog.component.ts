import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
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
export class PfConfirmationDialogComponent {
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

  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  protected readonly titleId = uniqueId('pf-dialog-title');
  protected readonly messageId = uniqueId('pf-dialog-message');

  constructor() {
    effect(() => {
      if (this.open()) {
        setTimeout(() => {
          const cancel = this.dialog()?.nativeElement.querySelector<HTMLButtonElement>(
            '.pf-dialog__actions button',
          );
          cancel?.focus();
        }, 0);
      }
    });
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
    }
  }
}
