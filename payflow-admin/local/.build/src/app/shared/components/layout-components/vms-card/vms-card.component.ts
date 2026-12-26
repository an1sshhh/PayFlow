import { Component, input, output, ChangeDetectionStrategy } from '@angular/core';

import { VmsSpinnerComponent } from '../../ui-components/vms-spinner/vms-spinner.component';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-card',
  standalone: true,
  imports: [VmsSpinnerComponent],
  templateUrl: './vms-card.component.html',
  styleUrls: ['./vms-card.component.scss']
})
export class VmsCardComponent {
  readonly title = input<string>('');
  readonly subtitle = input<string>('');
  readonly image = input<string>('');
  readonly elevation = input<'none' | 'small' | 'medium' | 'large'>('small');
  readonly variant = input<'default' | 'outlined' | 'elevated'>('default');
  readonly clickable = input<boolean>(false);
  readonly loading = input<boolean>(false);
  readonly disabled = input<boolean>(false);

  readonly cardClick = output<void>();

  onCardClick(): void {
    if (this.clickable() && !this.disabled() && !this.loading()) {
      // TODO: The 'emit' function requires a mandatory void argument
      this.cardClick.emit();
    }
  }
}
