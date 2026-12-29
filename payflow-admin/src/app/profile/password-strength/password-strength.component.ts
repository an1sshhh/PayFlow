import { Component, OnChanges, SimpleChange, input, output } from '@angular/core';
import { guessablePasswordReason } from '../../shared/utils/password-policy';


@Component({
  selector: 'app-password-strength',
  standalone: true,
  imports: [],
  templateUrl: './password-strength.component.html',
  styleUrls: ['./password-strength.component.scss']
})
export class PasswordStrengthComponent implements OnChanges {
  public readonly passwordToCheck = input<string>('');
  readonly passwordStrength = output<boolean>();
  bar0: string = 'var(--pf-tint-3)';
  bar1: string = 'var(--pf-tint-3)';
  bar2: string = 'var(--pf-tint-3)';
  bar3: string = 'var(--pf-tint-3)';

  msg = '';

  private readonly colors = ['var(--pf-danger)', 'var(--pf-danger)', 'var(--pf-danger)', 'var(--pf-success)'];

  private static checkStrength(p: string): number {
    let force = 0;
    const regex = /[$-/:-?{-~!"^_@`[\]]/g;

    const lowerLetters = /[a-z]+/.test(p);
    const upperLetters = /[A-Z]+/.test(p);
    const numbers = /[0-9]+/.test(p); // NOSONAR
    const symbols = regex.test(p);

    const flags = [lowerLetters, upperLetters, numbers, symbols];

    let passedMatches = 0;
    for (const flag of flags) {
      passedMatches += flag === true ? 1 : 0;
    }

    // Calculate length bonus based on password length
    let lengthBonus = 0;
    if (p.length >= 12) {
      lengthBonus = 5;
    } else if (p.length >= 10) {
      lengthBonus = 1;
    }

    force += 2 * p.length + lengthBonus;
    force += passedMatches * 10;

    // short password
    force = (p.length < 12) ? Math.min(force, 10) : force;

    // poor variety of characters
    force = (passedMatches === 1) ? Math.min(force, 10) : force;
    force = (passedMatches === 2) ? Math.min(force, 20) : force;
    force = (passedMatches === 3) ? Math.min(force, 30) : force;
    force = (passedMatches === 4) ? Math.min(force, 40) : force;

    return force;
  }

  ngOnChanges(changes: { [propName: string]: SimpleChange }): void {
    const password = changes['passwordToCheck']?.currentValue;
    this.setBarColors(4, 'var(--pf-tint-3)');
    const guessable = password ? guessablePasswordReason(password) : null;
    if (guessable) {
      // The server refuses these, so never rate them "Good".
      this.setBarColors(1, this.colors[0]);
      this.msg = guessable;
      this.passwordStrength.emit(false);
    } else if (password) {
      const c = this.getColor(PasswordStrengthComponent.checkStrength(password));
      this.setBarColors(c.idx, c.col);

      const pwdStrength = PasswordStrengthComponent.checkStrength(password);
      pwdStrength === 40 ? this.passwordStrength.emit(true) : this.passwordStrength.emit(false);

      switch (c.idx) {
        case 1:
          this.msg = 'Poor';
          break;
        case 2:
          this.msg = 'Not good';
          break;
        case 3:
          this.msg = 'Average';
          break;
        case 4:
          this.msg = 'Good';
          break;
      }
    } else {
      this.msg = '';
    }
  }


  private getColor(s: number): { idx: number; col: string } {
  let idx = 0;
  if (s <= 10) {
      idx = 0; // NOSONAR
  } else if (s <= 20) {
      idx = 1;
  } else if (s <= 30) {
      idx = 2;
  } else if (s <= 40) {
      idx = 3;
  } else {
      idx = 4;
  }
  const safeIdx = Math.min(idx, this.colors.length - 1);
  return {
      idx: safeIdx + 1,
      col: this.colors[safeIdx]
  };
}

  private setBarColors(count: number, col: string): void {
    for (let n = 0; n < count; n++) {
        (this as any)['bar' + n] = col;
    }
  }

}