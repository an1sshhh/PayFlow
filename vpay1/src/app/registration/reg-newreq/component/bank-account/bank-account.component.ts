import { Component, effect, input } from '@angular/core';
import {
  AbstractControl,
  FormControl,
  FormGroup,
  ReactiveFormsModule,
  ValidationErrors,
  Validators,
} from '@angular/forms';

import { PfInputComponent, PfValidationMessageComponent } from '../../../../shared/components';
import { RegistrationDetail } from '../../reg-newreq.models';

export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** Both account number fields must match. */
export function accountNumberMatchValidator(group: AbstractControl): ValidationErrors | null {
  const account = group.get('bank_acc_number')?.value;
  const confirm = group.get('bank_acc_number_confirm')?.value;
  return account && confirm && account !== confirm ? { accountNumberMismatch: true } : null;
}

/** Bank Account tab: settlement account of the registration (read-only). */
@Component({
  selector: 'app-bank-account',
  standalone: true,
  imports: [ReactiveFormsModule, PfInputComponent, PfValidationMessageComponent],
  templateUrl: './bank-account.component.html',
  styleUrls: ['./bank-account.component.scss'],
})
export class BankAccountComponent {
  readonly registrationData = input<RegistrationDetail | null>(null);

  protected readonly ifscMessages = { pattern: 'Please enter a valid IFSC code (e.g., ABCD0123456)' };

  protected readonly form = new FormGroup(
    {
      bank_acc_holder_name: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      bank_ifsc: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(IFSC_PATTERN)],
      }),
      bank_acc_number: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
      bank_acc_number_confirm: new FormControl('', { nonNullable: true, validators: [Validators.required] }),
    },
    { validators: accountNumberMatchValidator },
  );

  constructor() {
    effect(() => {
      const data = this.registrationData();
      this.form.reset({
        bank_acc_holder_name: data?.bank_acc_holder_name ?? '',
        bank_ifsc: data?.bank_ifsc ?? '',
        bank_acc_number: data?.bank_acc_number ?? '',
        bank_acc_number_confirm: data?.bank_acc_number ?? '',
      });
    });
  }
}
