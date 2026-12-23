import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { scorePassword } from './password-strength.util';

/**
 * Four-bar strength meter shown under a new password field:
 *
 *   <app-password-strength [password]="newPassword()"></app-password-strength>
 */
@Component({
  selector: 'app-password-strength',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './password-strength.component.html',
  styleUrls: ['./password-strength.component.scss'],
})
export class PasswordStrengthComponent {
  readonly password = input<string>('');

  protected readonly bars = [1, 2, 3, 4] as const;
  protected readonly strength = computed(() => scorePassword(this.password()));
}
