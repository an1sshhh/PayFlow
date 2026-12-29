import { Component, input, output } from '@angular/core';

import { PfButtonComponent, PfModalComponent } from '../../../ui';

@Component({
  selector: 'app-show-validation-sms',
  standalone: true,
  imports: [PfModalComponent, PfButtonComponent],
  templateUrl: './show-validation-sms.component.html',
  styleUrl: './show-validation-sms.component.scss'
})
export class ShowValidationSmsComponent {
  readonly message = input<string>('');
  readonly visible = input<boolean>(true);
  readonly close = output<void>(); //NOSONAR

  onClose(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.close.emit();
  }
}
