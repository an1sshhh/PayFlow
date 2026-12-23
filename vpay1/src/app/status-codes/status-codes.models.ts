import { FormControl, FormGroup } from '@angular/forms';

/**
 * Status Codes > Status Codes List: page types. The API types (StatusCode, its requests and
 * query) live in shared/models/status-code.model.ts (CONTRACT 13.19):
 *
 *   GET   status-codes        page, limit, code, description, active, sort
 *   GET   status-codes/:id
 *   POST  status-codes        { code, description, abbreviation, message, active }
 *   PATCH status-codes/:id    any of the same fields
 */

export type StatusCodeMode = 'create' | 'view' | 'edit';

export type StatusCodeState = 'Active' | 'Suspended';

/** Table row. */
export interface StatusCodeRow {
  id: string;
  code: string;
  description: string;
  status: StatusCodeState;
}

export interface StatusCodeFilters {
  code: string;
  description: string;
  /** 'true' = Active, 'false' = Suspended, null = any. */
  status: 'true' | 'false' | null;
}

/** Control names follow the API fields, so validation issue paths land on them as is. */
export type StatusCodeForm = FormGroup<{
  code: FormControl<string>;
  description: FormControl<string>;
  abbreviation: FormControl<string>;
  message: FormControl<string>;
  active: FormControl<'true' | 'false' | null>;
}>;

export type StatusCodeFormValue = ReturnType<StatusCodeForm['getRawValue']>;

/** What the edit modal reports to the list (errors stay in the open form). */
export interface StatusCodeResult {
  saved: true;
  message: string;
}
