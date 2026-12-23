import { Injectable } from '@angular/core';

import { PaymentMethodKind, SelectOption } from '../shared/models';
import { COUNTRY_OPTIONS } from './payment-method.countries';
import { EditFieldConfig, EntityConfig } from './payment-method.models';

/** Active / Inactive picker of every edit form (API field `active`). */
export const STATUS_OPTIONS: ReadonlyArray<SelectOption<boolean>> = [
  { value: true, label: 'Active' },
  { value: false, label: 'Inactive' },
];

/** Characters the API rejects in names and free text: { } [ ]. */
export const NO_BRACES_PATTERN = '^[^{}\\[\\]]*$';
export const NO_BRACES_MESSAGE = 'The characters { } [ ] are not allowed';

/** Master code: the API trims and upper-cases, then allows 1-40 of A-Z 0-9 _ . - */
export const MASTER_CODE_PATTERN = '^\\s*[A-Za-z0-9_.\\-]{1,40}\\s*$';
export const MASTER_CODE_MESSAGE = 'Use 1-40 letters, digits, _ . or -';

/** Logo rules of the API: png / jpeg / webp, at most 200 KB (no SVG). */
export const LOGO_ACCEPT = 'image/png,image/jpeg,image/webp';
export const LOGO_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp'];
export const LOGO_MAX_BYTES = 200 * 1024;

interface StandardConfig {
  entityLabel: string;
  imagePreviewSize: string;
  codeLabel: string;
  nameLabel: string;
  codePlaceholder: string;
  namePlaceholder: string;
  imageLabel: string;
}

const STANDARD_CONFIGS: Record<PaymentMethodKind, StandardConfig> = {
  banks: {
    entityLabel: 'Bank',
    imagePreviewSize: '200x100px',
    codeLabel: 'Bank code',
    nameLabel: 'Bank name',
    codePlaceholder: 'Enter bank code',
    namePlaceholder: 'Enter bank name',
    imageLabel: 'Bank logo',
  },
  cards: {
    entityLabel: 'Card',
    imagePreviewSize: '200x120px',
    codeLabel: 'Card code',
    nameLabel: 'Card name',
    codePlaceholder: 'Enter card code',
    namePlaceholder: 'Enter card name',
    imageLabel: 'Card logo',
  },
  upi: {
    entityLabel: 'UPI provider',
    imagePreviewSize: '150x150px',
    codeLabel: 'UPI code',
    nameLabel: 'UPI provider name',
    codePlaceholder: 'Enter UPI code',
    namePlaceholder: 'Enter UPI provider name',
    imageLabel: 'UPI logo',
  },
  wallets: {
    entityLabel: 'Wallet',
    imagePreviewSize: '150x150px',
    codeLabel: 'Wallet code',
    nameLabel: 'Wallet name',
    codePlaceholder: 'Enter wallet code',
    namePlaceholder: 'Enter wallet name',
    imageLabel: 'Wallet logo',
  },
};

/**
 * Edit-form configuration of each payment method (local copy of the reference panel's shared
 * PaymentMethodConfigService). Field keys are the API fields, so validation issues land on the
 * right control: code, name, logo and active for every master (+ popular for banks); country,
 * binFrom, binTo, bankCode, cardType and active for BIN ranges.
 */
@Injectable({ providedIn: 'root' })
export class PaymentMethodConfigService {
  readonly countries = COUNTRY_OPTIONS;

  getBanksConfig(): EntityConfig {
    const config = this.standard('banks');
    const fields = [...config.fields];
    fields.splice(fields.length - 1, 0, {
      key: 'popular',
      label: 'Popular bank',
      type: 'switch',
      hint: 'Shown first in bank pickers',
      defaultValue: false,
    });
    return { ...config, fields };
  }

  getCardsConfig(entityLabel = 'Card'): EntityConfig {
    return { ...this.standard('cards'), entityLabel };
  }

  getUpiConfig(): EntityConfig {
    return this.standard('upi');
  }

  getWalletsConfig(): EntityConfig {
    return this.standard('wallets');
  }

  getConfigByKind(kind: PaymentMethodKind): EntityConfig {
    return kind === 'banks' ? this.getBanksConfig() : this.standard(kind);
  }

  /** BIN mapping form. Bank code and card type are free text (not checked against the masters). */
  getBinNumbersConfig(): EntityConfig {
    return {
      entityType: 'bins',
      entityLabel: 'BIN mapping',
      fields: [
        {
          key: 'country',
          label: 'Country',
          type: 'select',
          placeholder: 'Select country',
          required: true,
          options: this.countries,
          errorMessages: { required: 'Country is required' },
        },
        this.binField('binFrom', 'BIN from', 'Enter starting BIN (6-8 digits)'),
        this.binField('binTo', 'BIN to', 'Enter ending BIN (6-8 digits)'),
        this.freeText('bankCode', 'Bank code', 'Enter bank code (e.g. BANK001)'),
        this.freeText('cardType', 'Card type', 'Enter card type (e.g. DEBIT01)'),
        {
          key: 'active',
          label: 'Status',
          type: 'select',
          required: true,
          defaultValue: true,
          options: STATUS_OPTIONS,
          errorMessages: { required: 'Status selection is required' },
        },
      ],
    };
  }

  private standard(kind: PaymentMethodKind): EntityConfig {
    const config = STANDARD_CONFIGS[kind];
    return {
      entityType: kind,
      entityLabel: config.entityLabel,
      imagePreviewSize: config.imagePreviewSize,
      fields: [
        {
          key: 'code',
          label: config.codeLabel,
          type: 'text',
          placeholder: config.codePlaceholder,
          hint: 'Saved in upper case',
          required: true,
          validation: { maxLength: 40, pattern: MASTER_CODE_PATTERN },
          errorMessages: { pattern: MASTER_CODE_MESSAGE },
        },
        {
          key: 'name',
          label: config.nameLabel,
          type: 'text',
          placeholder: config.namePlaceholder,
          required: true,
          validation: { maxLength: 100, pattern: NO_BRACES_PATTERN },
          errorMessages: { pattern: NO_BRACES_MESSAGE },
        },
        { key: 'logo', label: config.imageLabel, type: 'image' },
        {
          key: 'active',
          label: 'Status',
          type: 'select',
          required: true,
          defaultValue: true,
          options: STATUS_OPTIONS,
        },
      ],
    };
  }

  private freeText(key: string, label: string, placeholder: string): EditFieldConfig {
    return {
      key,
      label,
      type: 'text',
      placeholder,
      required: true,
      validation: { maxLength: 40, pattern: NO_BRACES_PATTERN },
      errorMessages: { required: `${label} is required`, pattern: NO_BRACES_MESSAGE },
    };
  }

  private binField(key: string, label: string, placeholder: string): EditFieldConfig {
    return {
      key,
      label,
      type: 'text',
      placeholder,
      required: true,
      validation: { minLength: 6, maxLength: 8, pattern: '^[0-9]+$' },
      errorMessages: {
        required: `${label} is required`,
        minlength: 'BIN must be at least 6 digits',
        maxlength: 'BIN cannot exceed 8 digits',
        pattern: 'BIN must contain only numbers',
      },
    };
  }
}
