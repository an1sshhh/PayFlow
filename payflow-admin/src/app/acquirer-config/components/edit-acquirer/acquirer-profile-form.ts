import {
  AbstractControl,
  FormArray,
  FormControl,
  FormGroup,
  ValidationErrors,
  Validators,
} from '@angular/forms';

import { AcquirerPayType, AcquirerProfileStatus } from '../../acquirer-config.models';

/** Rejects the characters the reference panel blocks in free text: { } [ ]. */
export const NO_BRACES_PATTERN = /^[^{}[\]]*$/;
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';

/** The acquirer's own code of a bank or wallet: 0-40 of A-Z a-z 0-9 _ . - (blank = master code). */
export const ACQUIRER_METHOD_CODE_PATTERN = /^[A-Za-z0-9_.-]*$/;
export const ACQUIRER_METHOD_CODE_MESSAGE = 'Use letters, digits, _ . or - only';

/**
 * One wallet or bank: mapping (Services Mapping) and MOP code (MOP Settings). For an existing
 * acquirer `key` is the master code and `active` false marks an inactive master.
 */
export type AcquirerMethodGroup = FormGroup<{
  key: FormControl<string>;
  name: FormControl<string>;
  active: FormControl<boolean>;
  selected: FormControl<boolean>;
  mopCode: FormControl<string>;
  mopDesc: FormControl<string>;
}>;

export type AcquirerStatusMappingGroup = FormGroup<{
  code: FormControl<string | null>;
  aqcode: FormControl<string>;
  trncode: FormControl<string>;
  desc: FormControl<string>;
}>;

/**
 * Reference-panel settings of an acquirer (see acquirer-config.models.ts), kept apart from the
 * PayFlow gateway form so that form and its PATCH stay exactly as they are.
 */
export type AcquirerProfileForm = FormGroup<{
  /** Only typed when creating; an existing acquirer keeps its code. */
  code: FormControl<string>;
  /** Active / InActive / Suspended; only Active sets the PayFlow `enabled` flag. */
  status: FormControl<AcquirerProfileStatus>;
  payType: FormControl<AcquirerPayType>;
  integrationType: FormControl<string | null>;
  baseCurrency: FormControl<string>;
  maxDowntimeCount: FormControl<number | null>;
  wallets: FormArray<AcquirerMethodGroup>;
  banks: FormArray<AcquirerMethodGroup>;
  statusMapping: FormArray<AcquirerStatusMappingGroup>;
}>;

/** Profile error keys and the tab that shows them. */
export const PROFILE_ERROR_TABS: Record<string, string> = {
  code: 'basic',
  status: 'basic',
  payType: 'basic',
  integrationType: 'basic',
  baseCurrency: 'basic',
  maxDowntimeCount: 'basic',
  // Only the MOP code and description of a wallet / bank row can be invalid.
  wallets: 'mop',
  banks: 'mop',
  statusMapping: 'status',
};

const text = (value = ''): FormControl<string> => new FormControl(value, { nonNullable: true });
const flag = (value = false): FormControl<boolean> => new FormControl(value, { nonNullable: true });

/** Whole number (local copy, so the service can import this file without a cycle). */
function wholeNumberValidator(control: AbstractControl): ValidationErrors | null {
  const value: unknown = control.value;
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return Number.isInteger(Number(value)) ? null : { integer: 'Enter a whole number.' };
}

export function createMethodGroup(key: string, name: string, active = true): AcquirerMethodGroup {
  return new FormGroup({
    key: text(key),
    name: text(name),
    active: flag(active),
    selected: flag(),
    mopCode: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(40), Validators.pattern(ACQUIRER_METHOD_CODE_PATTERN)],
    }),
    mopDesc: new FormControl('', {
      nonNullable: true,
      validators: [Validators.maxLength(200), Validators.pattern(NO_BRACES_PATTERN)],
    }),
  });
}

/** Status code and acquirer status code are mandatory; the array validator checks uniqueness. */
export function createStatusMappingGroup(
  code: string | null = null,
  aqcode = '',
  desc = '',
  trncode = '',
): AcquirerStatusMappingGroup {
  return new FormGroup({
    // Required, like the API (PUT gateways/:code/status-mapping).
    code: new FormControl<string | null>(code || null, [Validators.required]),
    aqcode: new FormControl(aqcode, {
      nonNullable: true,
      validators: [Validators.required, Validators.maxLength(64)],
    }),
    trncode: new FormControl(trncode, { nonNullable: true, validators: [Validators.maxLength(64)] }),
    desc: new FormControl(desc, {
      nonNullable: true,
      validators: [Validators.maxLength(200), Validators.pattern(NO_BRACES_PATTERN)],
    }),
  });
}

/** Lower-cased acquirer status codes typed more than once. */
export function duplicateAqcodes(values: readonly { aqcode?: string | null }[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    const code = (value.aqcode ?? '').trim().toLowerCase();
    if (!code) {
      continue;
    }
    if (seen.has(code)) {
      duplicates.add(code);
    }
    seen.add(code);
  }
  return duplicates;
}

function uniqueAqcodesValidator(control: AbstractControl): ValidationErrors | null {
  const value = control.value as { aqcode?: string | null }[] | null;
  return value && duplicateAqcodes(value).size ? { duplicateAqcode: true } : null;
}

export function createAcquirerProfileForm(): AcquirerProfileForm {
  return new FormGroup({
    code: new FormControl('', {
      nonNullable: true,
      validators: [
        Validators.required,
        Validators.maxLength(50),
        Validators.pattern(NO_BRACES_PATTERN),
      ],
    }),
    status: new FormControl<AcquirerProfileStatus>('active', { nonNullable: true }),
    payType: new FormControl<AcquirerPayType>('pay_in', { nonNullable: true }),
    integrationType: new FormControl<string | null>(null),
    baseCurrency: new FormControl('INR', { nonNullable: true, validators: [Validators.required] }),
    maxDowntimeCount: new FormControl<number | null>(5, [
      Validators.required,
      Validators.min(1),
      Validators.max(1000),
      wholeNumberValidator,
    ]),
    wallets: new FormArray<AcquirerMethodGroup>([]),
    banks: new FormArray<AcquirerMethodGroup>([]),
    statusMapping: new FormArray<AcquirerStatusMappingGroup>([], {
      validators: [uniqueAqcodesValidator],
    }),
  });
}
