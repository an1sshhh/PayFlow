/** Status Codes master: the platform's own response codes (CONTRACT 13.19). Staff only. */

/** `GET /status-codes/:id`, the rows of `GET /status-codes`. */
export interface StatusCode {
  /** `sc_` + 22 base62 characters. */
  id: string;
  /** Upper case, 1-20 characters of A-Z 0-9 _ . - */
  code: string;
  description: string;
  abbreviation: string;
  /** The text shown to merchants. */
  message: string;
  /** false = suspended: no longer resolves and cannot be picked in a new mapping. */
  active: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type StatusCodeSort = 'code' | '-code' | 'createdAt' | '-createdAt';

/** Query of `GET /status-codes`; `code` and `description` are literal "contains" filters. */
export interface StatusCodeListQuery {
  page?: number;
  limit?: number;
  code?: string;
  description?: string;
  active?: boolean;
  /** Default `-createdAt`. */
  sort?: StatusCodeSort;
}

/** Body of `POST /status-codes`; the API trims and upper-cases `code`. */
export interface CreateStatusCodeRequest {
  code: string;
  description: string;
  abbreviation: string;
  message: string;
  /** Default true. */
  active?: boolean;
}

/** Body of `PATCH /status-codes/:id`: at least one field. */
export type UpdateStatusCodeRequest = Partial<CreateStatusCodeRequest>;

/** `GET /status-codes/options`: active codes only, ordered by code, not paginated. */
export interface StatusCodeOption {
  code: string;
  description: string;
}
