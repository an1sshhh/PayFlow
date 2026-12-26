import { Component, effect, input, output, ChangeDetectionStrategy } from '@angular/core';
import { VmsSpinnerComponent } from '../vms-spinner/vms-spinner.component';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-progress-indicator',
  standalone: true,
  imports: [VmsSpinnerComponent],
  templateUrl: './vms-progress-indicator.component.html',
  styleUrls: ['./vms-progress-indicator.component.scss']
})
export class VmsProgressIndicatorComponent {
  readonly type = input<'linear' | 'circular' | 'dots' | 'spinner'>('linear');
  readonly value = input<number>(0);
  readonly indeterminate = input<boolean>(false);
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly color = input<string>('primary');
  readonly showLabel = input<boolean>(false);
  readonly label = input<string>('');

  readonly complete = output<void>();

  constructor() {
    effect(() => {
      if (this.value() >= 100 && !this.indeterminate()) {
        this.complete.emit();
      }
    });
  }

  get progressLabel(): string {
    const label = this.label();
    if (label) {
      return label;
    }
    return this.indeterminate() ? 'Loading...' : `${Math.round(this.value())}%`;
  }

  get strokeDasharray(): number {
    const radius = this.getCircularRadius();
    return 2 * Math.PI * radius;
  }

  get strokeDashoffset(): number {
    if (this.indeterminate()) return 0;
    const radius = this.getCircularRadius();
    const circumference = 2 * Math.PI * radius;
    return circumference - (this.value() / 100) * circumference;
  }

  getCircularRadius(): number {
    switch (this.size()) {
      case 'small': return 16;
      case 'large': return 24;
      default: return 20;
    }
  }
}
