import { Component, Input, input, output } from '@angular/core';
import { NgClass } from '@angular/common';

interface Step {
  name: string;
  is_completed: boolean;
}

@Component({
  selector: 'vms-step-wizard',
  templateUrl: './vms-step-wizard.component.html',
  styleUrls: ['./vms-step-wizard.component.css'],
  imports: [NgClass],
})
export class VmsStepWizardComponent {
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() steps: Step[] = [];
  // TODO: Skipped for migration because:
  //  Your application code writes to the input. This prevents migration.
  @Input() currentStepIndex: number = 0;
  readonly manualGoToStep = input<boolean>(false);

  readonly stepClick = output<number>();

  goToStep(index: number): void {
    if (!this.manualGoToStep()) {
      return;
    }
    this.currentStepIndex = index;
    this.steps = this.steps.map((step, i) => ({
      ...step,
      is_completed: i < index
    }));
    this.stepClick.emit(index);
  }
}
