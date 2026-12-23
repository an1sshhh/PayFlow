import { FormArray, FormControl, FormGroup, Validators } from '@angular/forms';

import { SelectOption } from '../../../shared/models';
import { EMAIL_PATTERN } from '../../merchant.utils';

/** Tabs added to Create Merchant after PROFILE, before CONTACT PERSON DETAILS. */
export type OnboardingTab = 'documents' | 'bank' | 'gst';

export const PHONE_PATTERN = /^\+?[0-9]{7,15}$/;
export const AREA_CODE_PATTERN = /^[A-Za-z0-9 -]{3,10}$/;
export const ADDRESS_PATTERN = /^[a-zA-Z0-9\s.,/#'-]+$/;
export const HOLDER_PATTERN = /^[a-zA-Z\s'-]+$/;
export const PAN_HOLDER_PATTERN = /^[a-zA-Z\s]+$/;
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const ACCOUNT_PATTERN = /^[0-9]{9,18}$/;
export const GST_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export const BUSINESS_TYPE_OPTIONS: SelectOption<string>[] = [
  { value: 'registered', label: 'Registered' },
  { value: 'individual', label: 'Individual' },
];

export const MONTHLY_VOLUME_OPTIONS: SelectOption<string>[] = [
  { value: '0-1', label: '0 - 1 lakh' },
  { value: '1-5', label: '1 - 5 lakh' },
  { value: '5-25', label: '5 - 25 lakh' },
  { value: '25-1', label: '25 lakh - 1 crore' },
  { value: '1above', label: '1 crore and above' },
];

export const EMPLOYEE_OPTIONS: SelectOption<string>[] = [
  { value: '1-19', label: '1 - 19' },
  { value: '20-99', label: '20 - 99' },
  { value: '100-499', label: '100 - 499' },
  { value: '500-1999', label: '500 - 1999' },
  { value: '2000-4999', label: '2000 - 4999' },
  { value: '5000+', label: '5000+' },
];

export const CURRENT_GATEWAY_OPTIONS: SelectOption<string>[] = [
  { value: 'none', label: 'None' },
  { value: 'in_house', label: 'In-house integration' },
  { value: 'other', label: 'Another payment gateway' },
];

export const FUNDED_OPTIONS: SelectOption<string>[] = [
  { value: 'Y', label: 'Yes' },
  { value: 'N', label: 'No' },
];

const text = (max: number, pattern?: RegExp): FormControl<string> =>
  new FormControl('', {
    nonNullable: true,
    validators: pattern ? [Validators.maxLength(max), Validators.pattern(pattern)] : [Validators.maxLength(max)],
  });
const choice = (): FormControl<string | null> => new FormControl<string | null>(null);

export type ContactGroup = FormGroup<{
  name: FormControl<string>;
  designation: FormControl<string>;
  phone_number: FormControl<string>;
  email_id: FormControl<string>;
}>;

export function contactGroup(): ContactGroup {
  return new FormGroup({
    name: new FormControl('', { nonNullable: true, validators: [Validators.required, Validators.maxLength(80)] }),
    designation: new FormControl('', { nonNullable: true, validators: [Validators.maxLength(80)] }),
    phone_number: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(PHONE_PATTERN)],
    }),
    email_id: new FormControl('', {
      nonNullable: true,
      validators: [Validators.required, Validators.pattern(EMAIL_PATTERN)],
    }),
  });
}

/** Optional onboarding details, sent once the merchant exists. */
export function buildOnboardingForm() {
  return new FormGroup({
    profile: new FormGroup({
      phone_number: text(16, PHONE_PATTERN),
      business_type: choice(),
      business_category: text(80),
      country: choice(),
      state: text(80),
      city: text(80),
      area_code: text(10, AREA_CODE_PATTERN),
      monthly_volume: choice(),
      employees: choice(),
      current_gateway: choice(),
      funded_startup: choice(),
      address: text(300, ADDRESS_PATTERN),
    }),
    bank: new FormGroup({
      bank_acc_holder_name: text(100, HOLDER_PATTERN),
      bank_ifsc: text(11, IFSC_PATTERN),
      bank_acc_number: text(18, ACCOUNT_PATTERN),
      bank_acc_number_confirm: text(18),
    }),
    gst: new FormGroup({
      gst_number: text(15, GST_PATTERN),
      pan_card_holder: text(100, PAN_HOLDER_PATTERN),
      pan_card: text(10, PAN_PATTERN),
    }),
    contacts: new FormArray<ContactGroup>([]),
  });
}

export type OnboardingForm = ReturnType<typeof buildOnboardingForm>;

export interface OnboardingFailure {
  tab: 'profile' | OnboardingTab | 'contact';
  message: string;
}

/** First problem of the optional details, in tab order. */
export function firstOnboardingFailure(form: OnboardingForm): OnboardingFailure | null {
  const { profile, bank, gst, contacts } = form.controls;
  const messages: [FormControl<string> | FormControl<string | null>, string, OnboardingFailure['tab']][] = [
    [profile.controls.phone_number, 'Enter a valid mobile number (7 to 15 digits).', 'profile'],
    [profile.controls.area_code, 'Enter a valid area code.', 'profile'],
    [profile.controls.address, 'The address contains characters that are not allowed.', 'profile'],
    [bank.controls.bank_acc_holder_name, 'Enter a valid account holder name.', 'bank'],
    [bank.controls.bank_ifsc, 'Enter a valid IFSC code (e.g., ABCD0123456).', 'bank'],
    [bank.controls.bank_acc_number, 'Enter a valid account number (9 to 18 digits).', 'bank'],
    [gst.controls.gst_number, 'Enter a valid GST number.', 'gst'],
    [gst.controls.pan_card_holder, 'Enter a valid PAN card holder name.', 'gst'],
    [gst.controls.pan_card, 'Enter a valid PAN (e.g., ABCDE1234F).', 'gst'],
  ];
  for (const [control, message, tab] of messages) {
    if (control.invalid) {
      control.markAsTouched();
      return { tab, message };
    }
  }
  const { bank_acc_number, bank_acc_number_confirm } = bank.getRawValue();
  if (bank_acc_number && bank_acc_number !== bank_acc_number_confirm) {
    bank.controls.bank_acc_number_confirm.setErrors({ mismatch: true });
    bank.controls.bank_acc_number_confirm.markAsTouched();
    return { tab: 'bank', message: 'Account numbers do not match.' };
  }
  if (contacts.invalid) {
    contacts.controls.forEach((group) => group.markAllAsTouched());
    return { tab: 'contact', message: 'Please complete every additional contact with a name, phone number and email.' };
  }
  return null;
}

/** The details to save, or null when nothing was filled in. */
export function onboardingPayload(form: OnboardingForm): Record<string, unknown> | null {
  const { profile, bank, gst, contacts } = form.getRawValue();
  const data: Record<string, unknown> = {};
  const add = (source: Record<string, string | null>, upper = false): void => {
    for (const [key, value] of Object.entries(source)) {
      const trimmed = (value ?? '').trim();
      if (trimmed) {
        data[key] = upper ? trimmed.toUpperCase() : trimmed;
      }
    }
  };
  add(profile);
  add(
    {
      bank_acc_holder_name: bank.bank_acc_holder_name,
      bank_ifsc: bank.bank_ifsc,
      bank_acc_number: bank.bank_acc_number,
    },
    true,
  );
  add(gst, true);
  if (typeof data['bank_acc_holder_name'] === 'string') {
    data['bank_acc_holder_name'] = bank.bank_acc_holder_name.trim();
  }
  if (typeof data['pan_card_holder'] === 'string') {
    data['pan_card_holder'] = gst.pan_card_holder.trim();
  }
  if (contacts.length) {
    data['contacts'] = contacts.map((contact) => ({
      ...contact,
      email_id: contact.email_id.trim().toLowerCase(),
    }));
  }
  return Object.keys(data).length ? data : null;
}
