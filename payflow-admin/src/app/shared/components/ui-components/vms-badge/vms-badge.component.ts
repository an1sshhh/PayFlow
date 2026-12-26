import { Component, input, ChangeDetectionStrategy } from '@angular/core';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  selector: 'vms-badge',
  standalone: true,
  imports: [],
  templateUrl: './vms-badge.component.html',
  styleUrls: ['./vms-badge.component.scss']
})
export class VmsBadgeComponent {
  readonly text = input<string | number>('');
  readonly type = input<'primary' | 'secondary' | 'success' | 'warning' | 'danger' | 'info'>('primary');
  readonly size = input<'small' | 'medium' | 'large'>('medium');
  readonly variant = input<'filled' | 'outlined' | 'dot'>('filled');
  readonly pulse = input<boolean>(false);
  readonly position = input<'top-right' | 'top-left' | 'bottom-right' | 'bottom-left' | 'inline'>('inline');
}
