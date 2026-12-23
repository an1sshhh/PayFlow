/** Configurations > SMTP Configuration: the mail server the platform sends email through. */

/** The stored SMTP settings (field names as the API stores them). */
export interface SmtpConfig {
  Server: string;
  PORT: number | null;
  User: string;
  Password: string;
  from_email: string;
  Bcc: string;
}

/** A stored record as it may arrive (PORT is sometimes text). */
export interface SmtpConfigRecord {
  Server?: string | null;
  PORT?: number | string | null;
  User?: string | null;
  Password?: string | null;
  from_email?: string | null;
  Bcc?: string | null;
}

/** Body of the generic list endpoint (the first record is the configuration). */
export interface SmtpFilterBody {
  model: 'smtp_config';
  filters: Record<string, string>;
  sortby: string;
  page: number;
  fields: string[];
}

export interface SmtpFilterData {
  items?: SmtpConfigRecord[];
}
