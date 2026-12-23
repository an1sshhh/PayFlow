import { SelectOption } from '../../../../../shared/models';

/** Row of `merchant/terminals/byid/:id` (logo bytes are never sent). */
export interface Terminal {
  _id: string;
  name: string;
  api_key: string;
  website: string;
  color?: string;
  narration?: string;
  description?: string;
  /** A = Approved, R = Suspended. */
  status: string;
  has_logo: boolean;
}

export interface TerminalRow extends Terminal {
  id: string;
  statusLabel: string;
  logoLabel: string;
}

export const TERMINAL_STATUS_OPTIONS: SelectOption<string>[] = [
  { value: 'A', label: 'Approved' },
  { value: 'R', label: 'Suspended' },
];

export const TERMINAL_NAME_MAX = 50;
export const TERMINAL_NAME_PATTERN = /^[a-zA-Z0-9\s\-_]+$/;
export const TERMINAL_LOGO_MAX_BYTES = 2 * 1024 * 1024;
export const TERMINAL_LOGO_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/gif'];
export const TERMINAL_PAGE_SIZE = 10;
