import { Component, Input, input, output, ChangeDetectionStrategy } from '@angular/core';

import { VmsSpinnerComponent } from '../../ui-components/vms-spinner/vms-spinner.component';
import { VmsIconComponent } from '../../ui-components/vms-icon/vms-icon.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-modal',
  standalone: true,
  imports: [VmsSpinnerComponent, VmsIconComponent],
  templateUrl: './vms-modal.component.html',
  styleUrls: ['./vms-modal.component.scss']
})
export class VmsModalComponent {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(visible)] binding: onClose() sets this to false and emits visibleChange.)
  @Input() visible: boolean = false;
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  //  (two-way [(isOpen)] binding: onClose() sets this to false and emits isOpenChange.)
  @Input() isOpen: boolean = false;
  readonly title = input<string>('');
  readonly size = input<'small' | 'medium' | 'large' | 'fullscreen'>('medium');
  readonly closable = input<boolean>(true);
  readonly backdrop = input<boolean>(true);
  readonly centered = input<boolean>(true);
  readonly loading = input<boolean>(false);

  readonly visibleChange = output<boolean>(); //NOSONAR
  readonly isOpenChange = output<boolean>(); //NOSONAR
  readonly close = output<void>(); //NOSONAR
  readonly backdropClick = output<void>(); //NOSONAR

  get isModalVisible(): boolean {
    return this.visible || this.isOpen;
  }

  onBackdropClick(event: Event): void {
    if (event.target === event.currentTarget && this.backdrop()) {
      // TODO: The 'emit' function requires a mandatory void argument
      this.backdropClick.emit();
      this.onClose();
    }
  }

  onClose(): void {
    this.visible = false;
    this.isOpen = false;
    this.visibleChange.emit(false);
    this.isOpenChange.emit(false);
    // TODO: The 'emit' function requires a mandatory void argument
    this.close.emit();
  }
}
