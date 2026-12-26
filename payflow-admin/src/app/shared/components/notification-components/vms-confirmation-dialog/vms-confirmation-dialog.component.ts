import { Component, Input, OnInit, input, output } from '@angular/core';
import { CommonModule } from '@angular/common';

export interface ConfirmationConfig {
  title?: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  type?: 'info' | 'warning' | 'error' | 'success';
  showIcon?: boolean;
  preventClose?: boolean;
}

@Component({
  selector: 'vms-confirmation-dialog',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './vms-confirmation-dialog.component.html',
  styleUrls: ['./vms-confirmation-dialog.component.scss']
})
export class VmsConfirmationDialogComponent implements OnInit {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(visible)] binding: close() sets this to false and emits visibleChange.)
  @Input() visible: boolean = false;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (ngOnInit merges defaultConfig into this in place.)
  @Input() config: ConfirmationConfig = {};
  readonly loading = input<boolean>(false);

  readonly visibleChange = output<boolean>();
  readonly confirm = output<void>();
  readonly cancel = output<void>();

  defaultConfig: ConfirmationConfig = {
    title: 'Confirm Action',
    message: 'Are you sure you want to proceed?',
    confirmText: 'Confirm',
    cancelText: 'Cancel',
    type: 'info',
    showIcon: true,
    preventClose: false
  };

  ngOnInit(): void {
    this.config = { ...this.defaultConfig, ...this.config };
  }

  onConfirm(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.confirm.emit();
  }

  onCancel(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.cancel.emit();
    this.close();
  }

  onBackdropClick(event: Event): void {
    if (this.config.preventClose) return;
    
    const target = event.target as HTMLElement;
    if (target.classList.contains('dialog-backdrop')) {
      this.close();
    }
  }

  onEscapeKey(event: KeyboardEvent): void {
    if (event.key === 'Escape' && !this.config.preventClose) {
      this.close();
    }
  }

  close(): void {
    this.visible = false;
    this.visibleChange.emit(false);
  }

  getIconClass(): string {
    switch (this.config.type) {
      case 'warning':
        return 'icon-warning';
      case 'error':
        return 'icon-error';
      case 'success':
        return 'icon-success';
      default:
        return 'icon-info';
    }
  }

  getTypeClass(): string {
    return `dialog--${this.config.type}`;
  }
}
