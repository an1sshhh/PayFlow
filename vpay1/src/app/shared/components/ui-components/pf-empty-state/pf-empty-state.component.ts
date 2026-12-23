import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { PfIconComponent, IconName } from '../pf-icon/pf-icon.component';

/**
 * Empty / no-results / not-available state. Project actions (pf-button) as content.
 *
 *   <pf-empty-state icon="payments" title="No payments yet"
 *                   description="Create a test payment to see it here.">
 *     <pf-button label="New test payment" icon="plus" (clicked)="create()"></pf-button>
 *   </pf-empty-state>
 */
@Component({
  selector: 'pf-empty-state',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-empty-state.component.html',
  styleUrls: ['./pf-empty-state.component.scss'],
})
export class PfEmptyStateComponent {
  readonly title = input<string>('Nothing here yet');
  readonly description = input<string>('');
  readonly icon = input<IconName>('inbox');
  /** Smaller paddings for use inside cards and tables. */
  readonly compact = input<boolean>(false);
  readonly tone = input<'default' | 'warning'>('default');
}
