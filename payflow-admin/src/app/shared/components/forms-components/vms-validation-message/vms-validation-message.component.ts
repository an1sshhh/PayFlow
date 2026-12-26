import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';

import { VmsIconComponent } from '../../ui-components/vms-icon/vms-icon.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-validation-message',
  standalone: true,
  imports: [VmsIconComponent],
  templateUrl: './vms-validation-message.component.html',
  styleUrls: ['./vms-validation-message.component.scss']
})
export class VmsValidationMessageComponent {
  readonly message = input<string>('');
  readonly type = input<'error' | 'warning' | 'info' | 'success'>('error');
  readonly show = input<boolean>(true);
  readonly icon = input<boolean>(true);
  readonly animated = input<boolean>(true);

  readonly messageClick = output<void>();

  getIconClass(): string {
    const iconMap = {
      error: 'close-circle-red.svg',
      warning: 'warning.svg',
      info: 'information-.svg',
      success: 'checkmark-circle.svg'
    };
    return iconMap[this.type()];
  }

  onMessageClick(): void {
    this.messageClick.emit();
  }
}
