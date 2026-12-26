import { Component, input, ChangeDetectionStrategy } from '@angular/core';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-step-header',
  templateUrl: './vms-step-header.component.html',
  styleUrl: './vms-step-header.component.css',
  standalone: true
})
export class VmsStepHeaderComponent {
  readonly title = input<string>('');
  readonly description = input<string>('');
}
