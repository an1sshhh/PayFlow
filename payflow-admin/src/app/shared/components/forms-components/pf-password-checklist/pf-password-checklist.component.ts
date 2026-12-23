import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { PasswordCheck } from '../../../utils/password.util';
import { PfIconComponent } from '../../ui-components/pf-icon/pf-icon.component';

/**
 * Live password checklist under a password field: a tick per rule that is met.
 *
 *   <pf-password-checklist [checks]="checks()" heading="Password Requirements:" />
 *
 * Build `checks` with `checkPassword(value, STAFF_PASSWORD_RULES)` (shared/utils/password.util).
 */
@Component({
  selector: 'pf-password-checklist',
  standalone: true,
  imports: [PfIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './pf-password-checklist.component.html',
  styleUrls: ['./pf-password-checklist.component.scss'],
})
export class PfPasswordChecklistComponent {
  readonly checks = input.required<readonly PasswordCheck[]>();
  /** Optional heading above the list ("Password Requirements:"). */
  readonly heading = input<string>('');
}
