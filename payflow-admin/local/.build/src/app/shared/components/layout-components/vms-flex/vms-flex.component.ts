import { Component, input, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-flex',
  imports: [CommonModule],
  templateUrl: './vms-flex.component.html',
  styleUrl: './vms-flex.component.scss'
})
export class VmsFlexComponent {
  readonly direction = input<'row' | 'column'>('row');
  readonly align = input<'start' | 'center' | 'end' | 'stretch'>('start');
  readonly justify = input<'start' | 'center' | 'end' | 'between' | 'around'>('start');
  readonly gap = input<string>('0');
}
