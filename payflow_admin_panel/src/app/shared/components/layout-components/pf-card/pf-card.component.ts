import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { PfIconComponent, IconName } from '../../ui-components/pf-icon/pf-icon.component';
import { PfSpinnerComponent } from '../../ui-components/pf-spinner/pf-spinner.component';

/**
 * Bordered surface with an optional header (title, subtitle, icon, actions) and footer.
 *
 *   <pf-card title="Routing decision" subtitle="Candidates in fallback order" icon="routing">
 *     <pf-button card-actions label="Re-run" variant="outline" size="sm"></pf-button>
 *     ...body...
 *     <div card-footer>...</div>
 *   </pf-card>
 */
@Component({
  selector: 'pf-card',
  standalone: true,
  imports: [PfIconComponent, PfSpinnerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-card.component.html',
  styleUrls: ['./pf-card.component.scss'],
})
export class PfCardComponent {
  readonly title = input<string>('');
  readonly subtitle = input<string>('');
  readonly icon = input<IconName | null>(null);
  readonly padding = input<'none' | 'sm' | 'md' | 'lg'>('md');
  /** Shows a spinner over the body. */
  readonly loading = input<boolean>(false);
  /** Highlights the card (selected item, primary summary). */
  readonly highlighted = input<boolean>(false);
}
