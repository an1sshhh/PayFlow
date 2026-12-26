import { Component, Input, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';

export type NotificationBannerType = 'info' | 'success' | 'warning' | 'error';
export type NotificationBannerPosition = 'top' | 'bottom';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-notification-banner',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-notification-banner.component.html',
  styleUrls: ['./vms-notification-banner.component.scss']
})
export class VmsNotificationBannerComponent {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(visible)] binding: show()/onClose() set this directly and emit visibleChange.)
  @Input() visible: boolean = false;
  readonly type = input<NotificationBannerType>('info');
  readonly position = input<NotificationBannerPosition>('top');
  readonly title = input<string>('');
  readonly message = input<string>('');
  readonly showIcon = input<boolean>(true);
  readonly showCloseButton = input<boolean>(true);
  readonly closable = input<boolean>(true);
  readonly autoClose = input<boolean>(false);
  readonly autoCloseDelay = input<number>(5000);
  readonly persistent = input<boolean>(false);
  readonly actionText = input<string>('');
  readonly customClass = input<string>('');

  readonly visibleChange = output<boolean>(); //NOSONAR
  readonly close = output<void>(); //NOSONAR
  readonly action = output<void>(); //NOSONAR

  private autoCloseTimeout?: number;
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void { // NOSONAR
    if (this.visible && this.autoClose() && !this.persistent()) {
      this.startAutoCloseTimer();
    }
  }

  ngOnDestroy(): void { // NOSONAR
    this.clearAutoCloseTimer();
  }

  onClose(): void {
    if (!this.closable()) return;

    this.visible = false;
    this.visibleChange.emit(false);
    this.close.emit();
    this.clearAutoCloseTimer();
  }

  onAction(): void {
    this.action.emit();
  }

  show(): void {
    this.visible = true;
    this.visibleChange.emit(true);

    if (this.autoClose() && !this.persistent()) {
      this.startAutoCloseTimer();
    }
  }

  hide(): void {
    this.onClose();
  }

  private startAutoCloseTimer(): void {
    this.clearAutoCloseTimer();
    this.autoCloseTimeout = window.setTimeout(() => {
      this.onClose();
      this.cdr.markForCheck();
    }, this.autoCloseDelay());
  }

  private clearAutoCloseTimer(): void {
    if (this.autoCloseTimeout) {
      window.clearTimeout(this.autoCloseTimeout);
      this.autoCloseTimeout = undefined;
    }
  }

  getBannerClasses(): string {
    const classes = [
      'vms-notification-banner',
      `banner-${this.type()}`,
      `banner-${this.position()}`,
      this.customClass()
    ].filter(Boolean);

    if (this.visible) {
      classes.push('banner-visible');
    }

    return classes.join(' ');
  }

  getIconName(): string {
    switch (this.type()) {
      case 'success':
        return 'check-circle';
      case 'warning':
        return 'exclamation-triangle';
      case 'error':
        return 'x-circle';
      default:
        return 'information-circle';
    }
  }
}
