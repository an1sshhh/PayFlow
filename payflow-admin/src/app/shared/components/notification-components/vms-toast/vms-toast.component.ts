import { Component, OnInit, OnDestroy, input, output, ChangeDetectionStrategy } from '@angular/core';

import { VmsIconComponent } from '../../ui-components/vms-icon/vms-icon.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-toast',
  standalone: true,
  imports: [VmsIconComponent],
  templateUrl: './vms-toast.component.html',
  styleUrls: ['./vms-toast.component.scss']
})
export class VmsToastComponent implements OnInit, OnDestroy {
  readonly message = input<string>('');
  readonly type = input<'success' | 'error' | 'warning' | 'info'>('info');
  readonly duration = input<number>(5000);
  readonly position = input<'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'top-center' | 'bottom-center'>('top-right');
  readonly showCloseButton = input<boolean>(true);
  readonly persistent = input<boolean>(false);
  readonly actionText = input<string>('');

  readonly closed = output<void>();
  readonly actionClick = output<void>();

  private timeoutId?: number;

  ngOnInit(): void {
    if (!this.persistent() && this.duration() > 0) {
      this.timeoutId = window.setTimeout(() => {
        this.close();
      }, this.duration());
    }
  }

  ngOnDestroy(): void {
    if (this.timeoutId) {
      clearTimeout(this.timeoutId);
    }
  }

  getIconClass(): string {
    const iconMap = {
      success: 'checkmark-circle.svg',
      error: 'close-circle.svg',
      warning: 'warning.svg',
      info: 'information-circle-white.svg'
    };
    return iconMap[this.type()];
  }

  close(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.closed.emit();
  }

  onActionClick(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.actionClick.emit();
  }
}
