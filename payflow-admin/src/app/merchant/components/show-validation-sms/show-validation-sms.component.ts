import { Component, input, output } from '@angular/core';

import { VmsModalComponent } from '../../../shared/components/layout-components/vms-modal/vms-modal.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';

@Component({
  selector: 'app-show-validation-sms',
  standalone: true,
  imports: [VmsModalComponent, VmsButtonComponent],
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
