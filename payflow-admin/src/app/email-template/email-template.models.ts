/** Configurations > Email Template Configuration: the emails the platform sends. */

/** A template as the list shows it. */
export interface EmailTemplateRow {
  _id: string;
  tmp_code: string;
  tmp_desc: string;
}

/** A full template (view and edit). `tmp_template` is the email's HTML. */
export interface EmailTemplate {
  _id?: string;
  tmp_code: string;
  tmp_desc: string;
  subject: string;
  tmp_template: string;
}

/** Body of the generic list endpoint. `tmp_code` is a `/text/` pattern. */
export interface EmailTemplateFilterBody {
  model: 'email_template';
  filters: { tmp_code?: string };
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
}

export interface EmailTemplateFilterData {
  items?: EmailTemplateRow[];
  total?: number;
}

export interface EmailTemplatePage {
  items: EmailTemplateRow[];
  total: number;
}

/** Body of the single-record read. */
export interface EmailTemplateFindBody {
  id: string;
  model: 'email_template';
  fields: string[];
}

/** Body of a save: creates, or updates the template whose `_id` the data carries. */
export interface EmailTemplateSaveBody {
  model: 'email_template';
  data: EmailTemplate;
}
