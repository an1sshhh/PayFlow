import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';

import { VmsIconComponent } from '../../ui-components/vms-icon/vms-icon.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-alert',
  standalone: true,
  imports: [VmsIconComponent],
  templateUrl: './vms-alert.component.html',
  styleUrls: ['./vms-alert.component.scss']
})
export class VmsAlertComponent {
  readonly type = input<'success' | 'error' | 'warning' | 'info'>('info');
  readonly title = input<string>('');
  readonly message = input<string>('');
  readonly dismissible = input<boolean>(true);
  readonly showIcon = input<boolean>(true);
  readonly variant = input<'filled' | 'outlined' | 'standard'>('standard');
  readonly actionText = input<string>('');

  readonly dismissed = output<void>();
  readonly actionClick = output<string>();

  getIconClass(): string {
    const iconMap = {
      // vms-icon loads assets/vms_images/<name> as-is, so these need their file extension.
      success: 'checkmark-circle.svg',
      error: 'close-circle.svg',
      warning: 'warning.svg',
      info: 'information-circle.svg'
    };
    return iconMap[this.type()];
  }

  onDismiss(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.dismissed.emit();
  }

  onActionClick(): void {
    this.actionClick.emit(this.actionText());
  }
}
