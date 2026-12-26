import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-step-footer',
  templateUrl: './vms-step-footer.component.html',
  styleUrl: './vms-step-footer.component.css',
  standalone: true,
  imports: []
})
export class VmsStepFooterComponent {
  readonly showBackButton = input<boolean>(true);
  readonly showSaveExit = input<boolean>(true);
  readonly showSaveNext = input<boolean>(true);
  readonly saveNextDisabled = input<boolean>(false);
  readonly saveExitLabel = input<string>('Save & Exit');
  readonly saveNextLabel = input<string>('Save and Next');
  readonly backLabel = input<string>('Back');

  readonly onSaveExit = output<void>(); //NOSONAR
  readonly onSaveNext = output<void>(); //NOSONAR
  readonly onBack = output<void>(); //NOSONAR

  handleSaveExit() {
    this.onSaveExit.emit();
  }

  handleSaveNext() {
    this.onSaveNext.emit();
  }

  handleBack() {
    this.onBack.emit();
  }
}
