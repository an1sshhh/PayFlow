import { FormControl, FormGroup, ValidatorFn, Validators } from '@angular/forms';

import { PfMultiSelectValue, PfSelectValue } from '../shared/components';
import { SelectOption } from '../shared/models';
import { asRecord, readBool, readString } from './merchant.utils';

/** Field keys use `__` for nesting: `sftp_primary__host` is `sftp_primary.host` in the document. */
export const PATH_SEPARATOR = '__';

/** The parent object and last key of a (nested) field key in a document. */
function leafOf(source: Record<string, unknown>, key: string): [Record<string, unknown>, string] {
  const parts = key.split(PATH_SEPARATOR);
  let current = source;
  for (const part of parts.slice(0, -1)) {
    current = asRecord(current[part]);
  }
  return [current, parts[parts.length - 1]];
}

function writePath(target: Record<string, unknown>, key: string, value: unknown): void {
  const parts = key.split(PATH_SEPARATOR);
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = { ...asRecord(current[part]) };
    current[part] = next;
    current = next;
  }
  current[parts[parts.length - 1]] = value;
}

/**
 * Field definitions of the merchant configuration tabs whose API is planned (bank services,
 * other settings, token config, SFTP, PGP, ...). One definition renders one pf- control in
 * `<app-config-fields>` and maps to one key of the saved document.
 */
export type ConfigFieldType =
  | 'text'
  | 'number'
  | 'password'
  | 'url'
  | 'email'
  | 'textarea'
  | 'switch'
  | 'checkbox'
  | 'select'
  | 'multi';

export type ConfigValue = string | boolean | PfMultiSelectValue[];

export interface ConfigField {
  key: string;
  label: string;
  type: ConfigFieldType;
  hint?: string;
  placeholder?: string;
  options?: readonly SelectOption<PfSelectValue>[];
  min?: number;
  max?: number;
  maxLength?: number;
  pattern?: RegExp;
  patternMessage?: string;
  required?: boolean;
  monospace?: boolean;
  /** Spans the whole row of the grid (text areas, switches with long descriptions). */
  full?: boolean;
  /** Shown only while this boolean control is on. */
  showIf?: string;
  /** Shown only while this control has one of these values. */
  showWhen?: { key: string; values: readonly PfSelectValue[] };
  /** Default for a new document. */
  defaultValue?: ConfigValue;
}

export interface ConfigSection {
  id: string;
  title: string;
  description?: string;
  fields: readonly ConfigField[];
}

export type ConfigControls = Record<string, FormControl<ConfigValue>>;
export type ConfigFormGroup = FormGroup<ConfigControls>;

function defaultOf(field: ConfigField): ConfigValue {
  if (field.defaultValue !== undefined) {
    return field.defaultValue;
  }
  if (field.type === 'switch' || field.type === 'checkbox') {
    return false;
  }
  if (field.type === 'multi') {
    return [];
  }
  return '';
}

function validatorsOf(field: ConfigField): ValidatorFn[] {
  const validators: ValidatorFn[] = [];
  if (field.required) {
    validators.push(Validators.required);
  }
  if (field.min !== undefined) {
    validators.push(Validators.min(field.min));
  }
  if (field.max !== undefined) {
    validators.push(Validators.max(field.max));
  }
  if (field.maxLength !== undefined) {
    validators.push(Validators.maxLength(field.maxLength));
  }
  if (field.pattern) {
    validators.push(Validators.pattern(field.pattern));
  }
  if (field.type === 'email') {
    validators.push(Validators.email);
  }
  return validators;
}

export function allFields(sections: readonly ConfigSection[]): ConfigField[] {
  return sections.flatMap((section) => [...section.fields]);
}

/** One control per field of the sections. */
export function buildConfigGroup(fields: readonly ConfigField[]): ConfigFormGroup {
  const controls: ConfigControls = {};
  for (const field of fields) {
    controls[field.key] = new FormControl<ConfigValue>(defaultOf(field), {
      nonNullable: true,
      validators: validatorsOf(field),
    });
  }
  return new FormGroup(controls);
}

/** Fills the controls from a saved document (missing keys get their default). */
export function patchConfigGroup(
  group: ConfigFormGroup,
  fields: readonly ConfigField[],
  source: Record<string, unknown>,
): void {
  for (const field of fields) {
    const control = group.controls[field.key];
    if (!control) {
      continue;
    }
    const fallback = defaultOf(field);
    const [parent, leaf] = leafOf(source, field.key);
    let value: ConfigValue;
    if (field.type === 'switch' || field.type === 'checkbox') {
      value = readBool(parent, leaf, fallback === true);
    } else if (field.type === 'multi') {
      const raw = parent[leaf];
      value = Array.isArray(raw)
        ? raw.filter((item): item is PfMultiSelectValue =>
            typeof item === 'string' || typeof item === 'number',
          )
        : fallback;
    } else {
      value = readString(parent, leaf, typeof fallback === 'string' ? fallback : '');
    }
    control.setValue(value, { emitEvent: false });
  }
  group.updateValueAndValidity();
}

/**
 * The document to save (nested for `__` keys): numbers stay numbers, empty numbers are null.
 * `base` keeps the keys of the loaded document that the fields do not cover.
 */
export function configValues(
  group: ConfigFormGroup,
  fields: readonly ConfigField[],
  base: Record<string, unknown> = {},
): Record<string, unknown> {
  const raw = group.getRawValue();
  const out: Record<string, unknown> = { ...base };
  for (const field of fields) {
    const value = raw[field.key];
    let saved: unknown = value;
    if (field.type === 'number') {
      const text = typeof value === 'string' ? value.trim() : String(value);
      saved = text === '' || !Number.isFinite(Number(text)) ? null : Number(text);
    } else if (typeof value === 'string') {
      saved = value.trim();
    }
    writePath(out, field.key, saved);
  }
  return out;
}

/** True when the field is shown for the current values. */
export function isFieldVisible(field: ConfigField, values: Record<string, ConfigValue>): boolean {
  if (field.showIf && values[field.showIf] !== true) {
    return false;
  }
  if (field.showWhen) {
    const current = values[field.showWhen.key];
    return field.showWhen.values.some((value) => value === current);
  }
  return true;
}

/** Hidden fields do not block a save: disable them, enable the shown ones. */
export function syncConfigVisibility(
  group: ConfigFormGroup,
  fields: readonly ConfigField[],
  readOnly: boolean,
): void {
  const values = group.getRawValue();
  for (const field of fields) {
    const control = group.controls[field.key];
    if (!control) {
      continue;
    }
    const enabled = !readOnly && isFieldVisible(field, values);
    if (enabled && control.disabled) {
      control.enable({ emitEvent: false });
    } else if (!enabled && control.enabled) {
      control.disable({ emitEvent: false });
    }
  }
  group.updateValueAndValidity({ emitEvent: false });
}

export const YES_NO_OPTIONS: SelectOption<string>[] = [
  { value: 'Y', label: 'Yes' },
  { value: 'N', label: 'No' },
];
