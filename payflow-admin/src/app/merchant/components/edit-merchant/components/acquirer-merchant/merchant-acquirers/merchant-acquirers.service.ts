import { Injectable, inject } from '@angular/core';
import {
  FormArray,
  FormControl,
  FormGroup,
  FormRecord,
  ValidatorFn,
  Validators,
} from '@angular/forms';
import { Observable, forkJoin } from 'rxjs';

import {
  ApiValidationIssue,
  GatewayCredentialField,
  GatewayIntegration,
  MerchantAcquirer,
  MerchantAcquirerInput,
  MerchantAcquirers,
  ReplaceMerchantAcquirersRequest,
  SelectOption,
} from '../../../../../../shared/models';
import { ApiError, ApiService, toData } from '../../../../../../shared/services';
import { applyServerIssues, validationMessage } from '../../../../../../shared/utils';

/** Whole number 1-999. */
export const PRIORITY_PATTERN = /^[1-9]\d{0,2}$/;
export const MAX_PRIORITY = 999;
/** Most entries `PUT /merchants/:id/acquirers` accepts. */
export const MAX_ACQUIRERS = 50;
/** Minutes the checkout link and a pending payment stay open; 0 = PayFlow's default (15). */
export const MAX_SESSION_TIMEOUT = 1440;
export const TITLE_MAX_LENGTH = 100;
/** Longest credential value the API accepts (long keys and certificates fit). */
export const CREDENTIAL_MAX_LENGTH = 4096;

export const ACQUIRER_MESSAGES = {
  saved: 'Acquirers saved successfully.',
  unreachable: 'The acquirer could not be reached. Nothing was saved.',
  checkFields: 'Check the highlighted fields. Nothing was saved.',
  fixBeforeSave: 'Fix the highlighted fields before saving.',
  saveFailed: 'The acquirers could not be saved.',
} as const;

export type CredentialRecord = FormRecord<FormControl<string>>;

/** One acquirer entry; control names follow the API paths (`acquirers.<i>.<field>`). */
export type AcquirerRowForm = FormGroup<{
  title: FormControl<string>;
  gatewayCode: FormControl<string | null>;
  /** Typed text, checked against PRIORITY_PATTERN. */
  priority: FormControl<string>;
  active: FormControl<boolean>;
  allowRefund: FormControl<boolean>;
  /** Typed minutes. */
  sessionTimeout: FormControl<string>;
  /** Public values as stored; secrets empty (blank keeps the stored one). */
  credentials: CredentialRecord;
}>;

/** The acquirers form: `applyServerIssues(form, issues)` maps the API paths onto it as they are. */
export type AcquirersForm = FormGroup<{
  paymentsEnabled: FormControl<boolean>;
  acquirers: FormArray<AcquirerRowForm>;
}>;

export type AcquirerRowValue = ReturnType<AcquirerRowForm['getRawValue']>;

/** What the block loads: the merchant's entries and every acquirer's credential fields. */
export interface AcquirersPage {
  data: MerchantAcquirers;
  integrations: GatewayIntegration[];
}

const endpoint = (merchantId: string): string =>
  `merchants/${encodeURIComponent(merchantId)}/acquirers`;
const INTEGRATIONS_ENDPOINT = 'gateways/integrations';

/**
 * ACQUIRERS > Acquirers: the merchant's acquirer entries (`GET` / `PUT /merchants/:id/acquirers`)
 * and the acquirers' credential fields (`GET /gateways/integrations`). The block renders every
 * error itself.
 */
@Injectable({ providedIn: 'root' })
export class MerchantAcquirersService {
  private readonly api = inject(ApiService);

  load(merchantId: string): Observable<AcquirersPage> {
    const options = { skipMerchantScope: true, skipErrorToast: true } as const;
    return forkJoin({
      data: this.api.get<MerchantAcquirers>(endpoint(merchantId), null, options).pipe(toData()),
      integrations: this.api
        .get<GatewayIntegration[]>(INTEGRATIONS_ENDPOINT, null, options)
        .pipe(toData()),
    });
  }

  /** Replaces the whole list; new or changed credentials are verified with the acquirer first. */
  save(merchantId: string, body: ReplaceMerchantAcquirersRequest): Observable<MerchantAcquirers> {
    return this.api
      .put<MerchantAcquirers>(endpoint(merchantId), body, {
        skipMerchantScope: true,
        skipErrorToast: true,
      })
      .pipe(toData());
  }

  // ── Form ──────────────────────────────────────────────────────────────────

  createForm(): AcquirersForm {
    return new FormGroup({
      paymentsEnabled: new FormControl(true, { nonNullable: true }),
      acquirers: new FormArray<AcquirerRowForm>([]),
    });
  }

  /** Puts the saved list in the form (rows in priority order). */
  fillForm(form: AcquirersForm, page: AcquirersPage): void {
    const rows = form.controls.acquirers;
    rows.clear({ emitEvent: false });
    for (const entry of page.data.acquirers) {
      rows.push(this.row(entry, page), { emitEvent: false });
    }
    form.controls.paymentsEnabled.setValue(page.data.paymentsEnabled, { emitEvent: false });
    form.markAsPristine();
    form.markAsUntouched();
    form.updateValueAndValidity();
  }

  /** A new row: the next free priority, the acquirer (and its name as title) when only one is left. */
  newRow(page: AcquirersPage, values: readonly AcquirerRowValue[]): AcquirerRowForm {
    const free = this.unusedIntegrations(page.integrations, values);
    const row = this.row(null, page);
    row.controls.priority.setValue(String(this.nextPriority(values)));
    if (free.length === 1) {
      row.controls.gatewayCode.setValue(free[0].code);
      this.onAcquirerChosen(row, page);
    }
    return row;
  }

  /** The acquirer of a row changed: its credential fields follow, the title defaults to its name. */
  onAcquirerChosen(row: AcquirerRowForm, page: AcquirersPage): void {
    const code = row.controls.gatewayCode.value;
    const stored = this.storedOf(code, page.data);
    this.setCredentialControls(row.controls.credentials, this.fieldsOf(code, page), stored);
    if (!row.controls.title.value.trim() && code) {
      row.controls.title.setValue(this.acquirerName(code, page));
    }
  }

  // ── Credential fields ─────────────────────────────────────────────────────

  /** The saved entry of an acquirer (credentials are stored per acquirer, whatever the row). */
  storedOf(code: string | null, data: MerchantAcquirers): MerchantAcquirer | undefined {
    return code ? data.acquirers.find((entry) => entry.gatewayCode === code) : undefined;
  }

  /**
   * The acquirer's credential fields; for an acquirer the integrations do not list, the keys
   * the saved entry has (public values and secret hints).
   */
  fieldsOf(code: string | null, page: AcquirersPage): GatewayCredentialField[] {
    if (!code) {
      return [];
    }
    const integration = page.integrations.find((item) => item.code === code);
    if (integration) {
      return integration.credentialFields;
    }
    const stored = this.storedOf(code, page.data);
    if (!stored) {
      return [];
    }
    return [
      ...Object.keys(stored.credentials).map((key) => ({
        key,
        label: key,
        secret: false,
        required: false,
      })),
      ...Object.keys(stored.hints).map((key) => ({ key, label: key, secret: true, required: false })),
    ];
  }

  acquirerName(code: string, page: AcquirersPage): string {
    return (
      page.integrations.find((item) => item.code === code)?.name ??
      this.storedOf(code, page.data)?.gatewayName ??
      code
    );
  }

  isSecretStored(field: GatewayCredentialField, stored: MerchantAcquirer | undefined): boolean {
    return field.secret && !!stored?.secretsStored.includes(field.key);
  }

  placeholderOf(field: GatewayCredentialField, stored: MerchantAcquirer | undefined): string {
    if (this.isSecretStored(field, stored)) {
      const hint = stored?.hints[field.key];
      return hint ? `Saved ${hint}` : 'Saved';
    }
    return `Enter ${field.label}`;
  }

  hintOf(field: GatewayCredentialField, stored: MerchantAcquirer | undefined): string {
    return this.isSecretStored(field, stored)
      ? 'Leave blank to keep the current value'
      : (field.help ?? '');
  }

  /** Required only while nothing is stored for a secret; public fields whenever required. */
  validatorsOf(field: GatewayCredentialField, stored: MerchantAcquirer | undefined): ValidatorFn[] {
    const validators: ValidatorFn[] = [Validators.maxLength(CREDENTIAL_MAX_LENGTH)];
    if (field.required && !this.isSecretStored(field, stored)) {
      validators.push(Validators.required);
    }
    if (field.pattern) {
      validators.push(Validators.pattern(new RegExp(field.pattern)));
    }
    return validators;
  }

  // ── Row checks ────────────────────────────────────────────────────────────

  /** Priorities used by more than one row, ascending. */
  duplicatePriorities(values: readonly AcquirerRowValue[]): number[] {
    const seen = new Map<number, number>();
    for (const value of values) {
      if (PRIORITY_PATTERN.test(value.priority.trim())) {
        const priority = Number(value.priority);
        seen.set(priority, (seen.get(priority) ?? 0) + 1);
      }
    }
    return [...seen]
      .filter(([, count]) => count > 1)
      .map(([priority]) => priority)
      .sort((a, b) => a - b);
  }

  duplicateMessage(priorities: readonly number[]): string {
    if (!priorities.length) {
      return '';
    }
    const list = priorities.join(', ');
    return priorities.length === 1
      ? `Priority ${list} is used by more than one acquirer. Each acquirer needs a unique priority.`
      : `Priorities ${list} are used by more than one acquirer. Each acquirer needs a unique priority.`;
  }

  /** After the highest priority in use (1 for the first row), else the lowest free one. */
  nextPriority(values: readonly AcquirerRowValue[]): number {
    const used = new Set(
      values
        .filter((value) => PRIORITY_PATTERN.test(value.priority.trim()))
        .map((value) => Number(value.priority)),
    );
    const top = used.size ? Math.max(...used) : 0;
    if (top < MAX_PRIORITY) {
      return top + 1;
    }
    for (let priority = 1; priority <= MAX_PRIORITY; priority += 1) {
      if (!used.has(priority)) {
        return priority;
      }
    }
    return MAX_PRIORITY;
  }

  /** Acquirers no row uses yet. */
  unusedIntegrations(
    integrations: readonly GatewayIntegration[],
    values: readonly AcquirerRowValue[],
  ): GatewayIntegration[] {
    const used = new Set(values.map((value) => value.gatewayCode));
    return integrations.filter((integration) => !used.has(integration.code));
  }

  /** Acquirer options of one row: one entry per acquirer, so those of other rows are disabled. */
  acquirerOptions(
    page: AcquirersPage,
    values: readonly AcquirerRowValue[],
    index: number,
  ): SelectOption<string>[] {
    const usedElsewhere = new Set(
      values.filter((_, other) => other !== index).map((value) => value.gatewayCode),
    );
    const options: SelectOption<string>[] = page.integrations.map((integration) => ({
      value: integration.code,
      label: integration.name,
      disabled: usedElsewhere.has(integration.code),
    }));
    const own = values[index]?.gatewayCode;
    if (own && !options.some((option) => option.value === own)) {
      options.push({ value: own, label: this.acquirerName(own, page) });
    }
    return options;
  }

  /**
   * What is wrong with the fields only the credentials dialog shows (credential values and the
   * session timeout), once revealed; '' when nothing.
   */
  dialogProblem(row: AcquirerRowForm, fields: readonly GatewayCredentialField[]): string {
    const record = row.controls.credentials;
    const recordError: unknown = record.errors?.['server'];
    if (typeof recordError === 'string' && recordError) {
      return recordError;
    }
    for (const field of fields) {
      const control = record.controls[field.key];
      if (control?.invalid && control.touched) {
        return this.fieldMessage(field.label, control.errors);
      }
    }
    const timeout = row.controls.sessionTimeout;
    if (timeout.invalid && timeout.touched) {
      return this.fieldMessage('Session Timeout', timeout.errors);
    }
    return '';
  }

  // ── Save ──────────────────────────────────────────────────────────────────

  /**
   * The PUT body: trimmed values; public credentials as typed (blank = unset) and a secret only
   * when one was typed (blank keeps the stored one).
   */
  buildBody(form: AcquirersForm, page: AcquirersPage): ReplaceMerchantAcquirersRequest {
    const value = form.getRawValue();
    return {
      paymentsEnabled: value.paymentsEnabled,
      acquirers: value.acquirers.map((row) => this.entryBody(row, page)),
    };
  }

  /**
   * Banner text of a refused save; validation issues (and the rejected entry of a 422) are put
   * on their controls first.
   */
  saveErrorMessage(form: AcquirersForm, error: ApiError): string {
    if (error.code === 'GATEWAY_CREDENTIALS_REJECTED') {
      this.applyIssues(form, error.issues);
      const reason = error.details?.['reason'];
      return typeof reason === 'string' && reason ? `${error.message}: ${reason}` : error.message;
    }
    if (error.status === 503) {
      return ACQUIRER_MESSAGES.unreachable;
    }
    if (error.isValidation) {
      const unmatched = this.applyIssues(form, error.issues);
      if (unmatched.length) {
        return unmatched.map((issue) => issue.message).join(' ');
      }
      return error.issues.length ? ACQUIRER_MESSAGES.checkFields : error.message;
    }
    return error.message || ACQUIRER_MESSAGES.saveFailed;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Puts the issues of a field (or of a row's credentials, shown under the row) on its control;
   * returns the others (the list, a whole row, unknown paths) for the banner.
   */
  private applyIssues(form: AcquirersForm, issues: ApiValidationIssue[]): ApiValidationIssue[] {
    const onField = issues.filter((issue) => {
      const control = form.get(issue.path);
      return control instanceof FormControl || control instanceof FormRecord;
    });
    const others = issues.filter((issue) => !onField.includes(issue));
    return [...applyServerIssues(form, onField), ...others];
  }

  private row(entry: MerchantAcquirer | null, page: AcquirersPage): AcquirerRowForm {
    const code = entry?.gatewayCode ?? null;
    const row: AcquirerRowForm = new FormGroup({
      title: new FormControl(entry?.title ?? '', {
        nonNullable: true,
        validators: [Validators.required, Validators.maxLength(TITLE_MAX_LENGTH)],
      }),
      gatewayCode: new FormControl<string | null>(code, Validators.required),
      priority: new FormControl(entry ? String(entry.priority) : '', {
        nonNullable: true,
        validators: [Validators.required, Validators.pattern(PRIORITY_PATTERN)],
      }),
      active: new FormControl(entry?.active ?? true, { nonNullable: true }),
      allowRefund: new FormControl(entry?.allowRefund ?? true, { nonNullable: true }),
      sessionTimeout: new FormControl(String(entry?.sessionTimeout ?? 0), {
        nonNullable: true,
        validators: [
          Validators.required,
          Validators.pattern(/^\d{1,4}$/),
          Validators.max(MAX_SESSION_TIMEOUT),
        ],
      }),
      credentials: new FormRecord<FormControl<string>>({}),
    });
    this.setCredentialControls(row.controls.credentials, this.fieldsOf(code, page), entry ?? undefined);
    return row;
  }

  private setCredentialControls(
    record: CredentialRecord,
    fields: readonly GatewayCredentialField[],
    stored: MerchantAcquirer | undefined,
  ): void {
    for (const key of Object.keys(record.controls)) {
      record.removeControl(key, { emitEvent: false });
    }
    for (const field of fields) {
      const value = field.secret ? '' : (stored?.credentials[field.key] ?? (field.required ? field.options?.[0]?.value : undefined) ?? '');
      record.addControl(
        field.key,
        new FormControl(value, { nonNullable: true, validators: this.validatorsOf(field, stored) }),
        { emitEvent: false },
      );
    }
    record.updateValueAndValidity();
  }

  private entryBody(row: AcquirerRowValue, page: AcquirersPage): MerchantAcquirerInput {
    const credentials: Record<string, string> = {};
    for (const field of this.fieldsOf(row.gatewayCode, page)) {
      const value = (row.credentials[field.key] ?? '').trim();
      if (value) {
        credentials[field.key] = value;
      }
    }
    return {
      title: row.title.trim(),
      gatewayCode: row.gatewayCode ?? '',
      priority: Number(row.priority),
      active: row.active,
      allowRefund: row.allowRefund,
      sessionTimeout: Number(row.sessionTimeout) || 0,
      credentials,
    };
  }

  private fieldMessage(label: string, errors: Record<string, unknown> | null): string {
    const server = errors?.['server'];
    if (typeof server === 'string' && server) {
      return `${label}: ${server}`;
    }
    return validationMessage(errors, label, { pattern: `${label} does not have the expected format.` });
  }
}
