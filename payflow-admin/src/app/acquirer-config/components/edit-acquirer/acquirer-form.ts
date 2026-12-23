import {
  AbstractControl,
  FormControl,
  FormGroup,
  ValidationErrors,
  Validators,
} from '@angular/forms';

import { Currency, PaymentMethod } from '../../../shared/models';
import { amountValidator, percentValidator, toMinorUnits } from '../../../shared/utils';
import { integerValidator } from '../../acquirer-config.service';
import { NO_BRACES_PATTERN } from './acquirer-profile-form';

export type AcquirerFeeGroup = FormGroup<{
  percent: FormControl<string>;
  fixed: FormControl<string>;
}>;

export type AcquirerServicesGroup = FormGroup<{
  card: FormControl<boolean>;
  upi: FormControl<boolean>;
  netbanking: FormControl<boolean>;
  wallet: FormControl<boolean>;
}>;

export type AcquirerFeesGroup = FormGroup<{
  card: AcquirerFeeGroup;
  upi: AcquirerFeeGroup;
  netbanking: AcquirerFeeGroup;
  wallet: AcquirerFeeGroup;
}>;

/** The Edit Acquirer form shared by the Basic Information, TDR and Other Settings tabs. */
export type AcquirerForm = FormGroup<{
  name: FormControl<string>;
  enabled: FormControl<boolean>;
  priority: FormControl<number | null>;
  services: AcquirerServicesGroup;
  currencies: FormControl<Currency[]>;
  fees: AcquirerFeesGroup;
  minAmount: FormControl<string>;
  maxAmount: FormControl<string>;
}>;

/** Form error keys and the tab that shows them. */
export const FORM_ERROR_TABS: Record<string, string> = {
  name: 'basic',
  enabled: 'basic',
  priority: 'basic',
  services: 'basic',
  currencies: 'basic',
  fees: 'tdr',
  minAmount: 'other',
  maxAmount: 'other',
};

function feeGroup(): AcquirerFeeGroup {
  return new FormGroup({
    percent: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, percentValidator],
    }),
    fixed: new FormControl('0.00', {
      nonNullable: true,
      validators: [Validators.required, amountValidator],
    }),
  });
}

const service = (): FormControl<boolean> => new FormControl(false, { nonNullable: true });

/** At least one service, and the minimum amount not above the maximum. */
function acquirerFormValidator(control: AbstractControl): ValidationErrors | null {
  const services = control.get('services')?.value as Record<string, boolean> | undefined;
  const errors: ValidationErrors = {};
  if (services && !Object.values(services).some((selected) => selected === true)) {
    errors['noService'] = true;
  }
  const min = toMinorUnits(String(control.get('minAmount')?.value ?? ''));
  const max = toMinorUnits(String(control.get('maxAmount')?.value ?? ''));
  if (min !== null && max !== null && min > max) {
    errors['limits'] = true;
  }
  return Object.keys(errors).length ? errors : null;
}

export function createAcquirerForm(): AcquirerForm {
  return new FormGroup(
    {
      name: new FormControl('', {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.maxLength(80),
          Validators.pattern(NO_BRACES_PATTERN),
        ],
      }),
      enabled: new FormControl(true, { nonNullable: true }),
      priority: new FormControl<number | null>(null, [
        Validators.required,
        Validators.min(1),
        Validators.max(1000),
        integerValidator,
      ]),
      services: new FormGroup({
        card: service(),
        upi: service(),
        netbanking: service(),
        wallet: service(),
      }),
      currencies: new FormControl<Currency[]>([], {
        nonNullable: true,
        validators: [Validators.required],
      }),
      fees: new FormGroup({
        card: feeGroup(),
        upi: feeGroup(),
        netbanking: feeGroup(),
        wallet: feeGroup(),
      }),
      minAmount: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, amountValidator],
      }),
      maxAmount: new FormControl('', {
        nonNullable: true,
        validators: [Validators.required, amountValidator],
      }),
    },
    { validators: acquirerFormValidator },
  );
}

/** Fee inputs of a service only count (and validate) while the service is selected. */
export function syncFeeControls(
  form: AcquirerForm,
  method: PaymentMethod,
  selected: boolean,
): void {
  const group = form.controls.fees.controls[method];
  if (selected && group.disabled && form.enabled) {
    group.enable({ emitEvent: false });
  } else if (!selected && group.enabled) {
    group.disable({ emitEvent: false });
  }
}
