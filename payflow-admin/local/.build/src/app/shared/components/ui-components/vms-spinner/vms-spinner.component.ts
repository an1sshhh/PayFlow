import { Component, input, ChangeDetectionStrategy } from '@angular/core';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-spinner',
  standalone: true,
  imports: [],
  templateUrl: './vms-spinner.component.html',
  styleUrls: ['./vms-spinner.component.scss']
})
export class VmsSpinnerComponent {
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly color = input<string>('');
  readonly type = input<'circular' | 'dots' | 'pulse'>('circular');
  readonly overlay = input<boolean>(false);
}
