import { Component, input, model, output } from '@angular/core';

import {
  PfButtonComponent,
  PfCopyButtonComponent,
  PfModalComponent,
  PfNotificationBannerComponent,
} from '../../../shared/components';
import { SecretRevealRow } from '../../merchant.models';

/**
 * One-time secret dialog: the values (MID, merchant secret, webhook signing secret) with copy
 * buttons and the "shown once" warning. The values live only in the parent while it is open.
 */
@Component({
  selector: 'app-secret-reveal',
  standalone: true,
  imports: [
    PfButtonComponent,
    PfCopyButtonComponent,
    PfModalComponent,
    PfNotificationBannerComponent,
  ],
  templateUrl: './secret-reveal.component.html',
  styleUrls: ['./secret-reveal.component.scss'],
})
export class SecretRevealComponent {
  readonly open = model<boolean>(false);
  readonly title = input<string>('Merchant credentials');
  readonly rows = input<readonly SecretRevealRow[]>([]);
  readonly message = input<string>('Copy it now and store it safely: it cannot be shown again.');
  /** Extra line under the values (e.g. the first user's email). */
  readonly note = input<string>('');
  /** Emitted once the dialog is closed (Done, Escape or the close button). */
  readonly done = output<void>();

  protected close(): void {
    this.open.set(false);
    this.done.emit();
  }

  /** Escape or the close button (pf-modal already set `open` to false). */
  protected onClosed(): void {
    this.done.emit();
  }
}
