import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { PfValidationMessageComponent } from '../pf-validation-message/pf-validation-message.component';

/**
 * Groups related controls under a heading (a <fieldset> with a legend), laid out in the
 * responsive form grid. Use it to structure long forms (Customer, Routing, Simulation ...).
 *
 *   <pf-field-group legend="Customer" description="Optional details shown on the payment">
 *     <pf-input formControlName="name" label="Name"></pf-input>
 *     <pf-input formControlName="email" label="Email" type="email"></pf-input>
 *   </pf-field-group>
 *
 * `columns` fixes the number of columns on desktop (1-4); 0 = auto-fit.
 * Put `class="form-grid-full"` on a child to span the whole row.
 */
@Component({
  selector: 'pf-field-group',
  standalone: true,
  imports: [PfValidationMessageComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-field-group.component.html',
  styleUrls: ['./pf-field-group.component.scss'],
})
export class PfFieldGroupComponent {
  readonly legend = input<string>('');
  readonly description = input<string>('');
  readonly columns = input<0 | 1 | 2 | 3 | 4>(0);
  /** Group-level error (e.g. "Pick at least one gateway"). */
  readonly error = input<string>('');
  /** Draw a border around the group. */
  readonly bordered = input<boolean>(false);
}
