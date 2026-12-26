import { Component, Input, OnInit, OnDestroy, input, output, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CommonModule } from '@angular/common';

export type SnackbarType = 'info' | 'success' | 'warning' | 'error';
export type SnackbarPosition = 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right';

export interface SnackbarAction {
  text: string;
  handler: () => void;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-snackbar',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-snackbar.component.html',
  styleUrls: ['./vms-snackbar.component.scss']
})
export class VmsSnackbarComponent implements OnInit, OnDestroy {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(visible)] binding: show()/hide() set this directly and emit visibleChange.)
  @Input() visible: boolean = false;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (static show()/success()/error()/warning()/info() factory methods construct
  //  an instance directly and Object.assign config onto it, bypassing Angular DI.)
  @Input() type: SnackbarType = 'info';
  readonly position = input<SnackbarPosition>('bottom-center');
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (set via the static factory methods, see `type` above.)
  @Input() message: string = '';
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (set via the static factory methods, see `type` above.)
  @Input() duration: number = 4000; // 0 = persistent
  readonly showIcon = input<boolean>(true);
  readonly showCloseButton = input<boolean>(true);
  readonly action = input<SnackbarAction | null>(null);
  readonly customClass = input<string>('');
  readonly multiline = input<boolean>(false);
  readonly preventDuplicates = input<boolean>(true);

  readonly visibleChange = output<boolean>();
  readonly dismissed = output<void>();
  readonly actionClick = output<void>();

  private autoHideTimer?: number;
  private static readonly openSnackbars: VmsSnackbarComponent[] = [];
  private readonly cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    if (this.visible) {
      this.show();
    }
  }

  ngOnDestroy(): void {
    this.clearAutoHideTimer();
    this.removeFromOpenList();
  }

  show(): void {
    if (this.preventDuplicates()) {
      this.dismissSimilarSnackbars();
    }

    this.visible = true;
    this.visibleChange.emit(true);
    VmsSnackbarComponent.openSnackbars.push(this);

    if (this.duration > 0) {
      this.startAutoHideTimer();
    }
  }

  hide(): void {
    this.visible = false;
    this.visibleChange.emit(false);
    this.dismissed.emit();
    this.clearAutoHideTimer();
    this.removeFromOpenList();
  }

  onActionClick(): void {
    const action = this.action();
    if (action) {
      action.handler();
      this.actionClick.emit();
    }
  }

  onCloseClick(): void {
    this.hide();
  }

  onMouseEnter(): void {
    this.clearAutoHideTimer();
  }

  onMouseLeave(): void {
    if (this.duration > 0 && this.visible) {
      this.startAutoHideTimer();
    }
  }

  private startAutoHideTimer(): void {
    this.clearAutoHideTimer();
    this.autoHideTimer = window.setTimeout(() => {
      this.hide();
      this.cdr.markForCheck();
    }, this.duration);
  }

  private clearAutoHideTimer(): void {
    if (this.autoHideTimer) {
      window.clearTimeout(this.autoHideTimer);
      this.autoHideTimer = undefined;
    }
  }

  private removeFromOpenList(): void {
    const index = VmsSnackbarComponent.openSnackbars.indexOf(this);
    if (index > -1) {
      VmsSnackbarComponent.openSnackbars.splice(index, 1);
    }
  }

  private dismissSimilarSnackbars(): void {
    VmsSnackbarComponent.openSnackbars
      .filter(snackbar => snackbar !== this && snackbar.message === this.message)
      .forEach(snackbar => snackbar.hide());
  }

  getSnackbarClasses(): string {
    const classes = [
      'vms-snackbar',
      `snackbar-${this.type}`,
      `snackbar-${this.position()}`,
      this.customClass()
    ].filter(Boolean);

    if (this.visible) {
      classes.push('snackbar-visible');
    }

    if (this.multiline()) {
      classes.push('snackbar-multiline');
    }

    return classes.join(' ');
  }

  getIconName(): string {
    switch (this.type) {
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

  // Static methods for programmatic usage
  static show(config: Partial<VmsSnackbarComponent>): VmsSnackbarComponent {
    // This would typically be implemented in a service
    // For now, it's just a placeholder
    const snackbar = new VmsSnackbarComponent();
    Object.assign(snackbar, config);
    snackbar.show();
    return snackbar;
  }

  static success(message: string, duration?: number): VmsSnackbarComponent {
    return this.show({ message, type: 'success', duration });
  }

  static error(message: string, duration?: number): VmsSnackbarComponent {
    return this.show({ message, type: 'error', duration });
  }

  static warning(message: string, duration?: number): VmsSnackbarComponent {
    return this.show({ message, type: 'warning', duration });
  }

  static info(message: string, duration?: number): VmsSnackbarComponent {
    return this.show({ message, type: 'info', duration });
  }
}
