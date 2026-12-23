/** Masters > Card Schema Registry: card number patterns per card scheme. */

export type CardSchemaStatus = 'active' | 'inactive';
export type CardSchemaStatusLabel = 'Active' | 'Inactive';
export type CardSchemaStatusFilter = 'all' | CardSchemaStatus;

/** A card schema regex entry as the API returns it. */
export interface CardSchemaRegex {
  _id: string;
  name: string;
  regex: string;
  status: CardSchemaStatus | string;
  description?: string;
  created_by?: string;
  created_by_name?: string;
  updated_by?: string;
  updated_by_name?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Body of `POST card-schema-regex/list`. */
export interface CardSchemaListRequest {
  page: number;
  pagesize: number;
  sortby: string;
  sortdirection: 1 | -1;
  filters: { status?: CardSchemaStatus };
}

/** `data` of `POST card-schema-regex/list`: the entries, or `{ items }`. */
export type CardSchemaListData = CardSchemaRegex[] | { items?: CardSchemaRegex[] };

/** A table row. */
export interface CardSchemaRow {
  id: string;
  name: string;
  regex: string;
  description: string;
  status: CardSchemaStatusLabel;
  statusRaw: CardSchemaStatus;
  updatedBy: string;
  updatedAt: string;
}

/** Body of `POST card-schema-regex/create` and `PUT card-schema-regex/:id`. */
export interface CardSchemaSaveRequest {
  name: string;
  regex: string;
  description: string;
  status: CardSchemaStatus;
}
