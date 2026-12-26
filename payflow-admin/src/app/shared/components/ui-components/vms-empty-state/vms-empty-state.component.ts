import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';

import { VmsIconComponent } from '../vms-icon/vms-icon.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-empty-state',
  standalone: true,
  imports: [VmsIconComponent],
  templateUrl: './vms-empty-state.component.html',
  styleUrls: ['./vms-empty-state.component.scss']
})
export class VmsEmptyStateComponent {
  readonly title = input<string>('No Data Available');
  readonly description = input<string>('');
  readonly icon = input<string>('inbox');
  readonly actionText = input<string>('');
  readonly secondaryActionText = input<string>('');
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly variant = input<'default' | 'error' | 'search' | 'filter'>('default');

  readonly actionClick = output<void>();
  readonly secondaryActionClick = output<void>();

  onActionClick(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.actionClick.emit();
  }

  onSecondaryActionClick(): void {
    // TODO: The 'emit' function requires a mandatory void argument
    this.secondaryActionClick.emit();
  }
}
