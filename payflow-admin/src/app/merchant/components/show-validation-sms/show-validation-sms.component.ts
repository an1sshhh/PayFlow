import { Component, input, model, output } from '@angular/core';

import { PfButtonComponent, PfIconComponent, PfModalComponent } from '../../../shared/components';

/** Small blocking dialog with one validation message and an "OK" button (Create Merchant). */
@Component({
  selector: 'app-show-validation-sms',
  standalone: true,
  imports: [PfButtonComponent, PfIconComponent, PfModalComponent],
  templateUrl: './show-validation-sms.component.html',
  styleUrls: ['./show-validation-sms.component.scss'],
})
export class ShowValidationSmsComponent {
  readonly visible = model<boolean>(false);
  readonly message = input<string>('');
  readonly closed = output<void>();

  protected onClose(): void {
    this.visible.set(false);
    this.closed.emit();
  }
}
