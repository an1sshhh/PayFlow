import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { PfIconComponent, IconName } from '../pf-icon/pf-icon.component';

/**
 * Compact token: an active filter, a gateway code in a list, a selectable option.
 *
 *   <pf-chip label="razorpay" icon="gateway"></pf-chip>
 *   <pf-chip label="Status: Captured" [removable]="true" (removed)="clearStatus()"></pf-chip>
 *   <pf-chip label="UPI" [selectable]="true" [selected]="isOn" (toggled)="toggle($event)"></pf-chip>
 */
@Component({
  selector: 'pf-chip',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-chip.component.html',
  styleUrls: ['./pf-chip.component.scss'],
})
export class PfChipComponent {
  readonly label = input.required<string>();
  readonly icon = input<IconName | null>(null);
  readonly removable = input<boolean>(false);
  readonly selectable = input<boolean>(false);
  readonly selected = input<boolean>(false);
  readonly disabled = input<boolean>(false);
  readonly tone = input<'default' | 'primary' | 'navy' | 'success' | 'warning'>('default');
  readonly monospace = input<boolean>(false);

  readonly removed = output<void>();
  readonly toggled = output<boolean>();

  protected toggle(): void {
    if (this.selectable() && !this.disabled()) {
      this.toggled.emit(!this.selected());
    }
  }
}
