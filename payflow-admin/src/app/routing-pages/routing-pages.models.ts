import { FormControl, FormGroup } from '@angular/forms';

/**
 * Masters > Routing Pages: the menu / page registry (`permission_master`) behind the Role
 * Management and Merchant access pickers.
 *
 * Planned endpoints (not served by the PayFlow API yet):
 *   POST base/filter          { model: 'permission_master', filters: { panel?, label?: '/x/' },
 *                               sortby: 'order', page, pagesize, sortdirection: 1, fields }
 *   POST base/find/data/byid  { model: 'permission_master', id, fields }
 *   POST base/create          { model: 'permission_master', data: RoutingPageData }  (update when `_id` is sent)
 *   POST base/delete          { model: 'permission_master', id }
 */

export const ROUTING_PAGES_MODEL = 'permission_master';

export type RoutingPanel = 'admin' | 'merchant';

/** Stored record. */
export interface RoutingPage {
  _id: string;
  panel?: string;
  pageId?: string;
  parentId?: string | null;
  label?: string;
  route?: string;
  icon?: string;
  svg?: string;
  access?: string[];
  order?: number;
  status?: boolean | string;
}

export interface RoutingPageList {
  items?: RoutingPage[];
  total?: number;
  pagination?: { totalItems?: number };
}

export type RoutingPageStatus = 'Active' | 'Suspended';

/** Table row. */
export interface RoutingPageRow {
  id: string;
  panel: string;
  panelLabel: string;
  label: string;
  route: string;
  parentId: string;
  parentLabel: string;
  accessText: string;
  status: RoutingPageStatus;
}

/** Minimal node used for the parent lookup and the Parent Page options. */
export interface RoutingNode {
  panel: string;
  pageId: string;
  parentId: string;
  label: string;
}

export interface RoutingPageFilters {
  /** null = all panels. */
  panel: RoutingPanel | null;
  label: string;
}

export interface RoutingPageFilterBody {
  model: typeof ROUTING_PAGES_MODEL;
  filters: Record<string, string>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
}

export interface RoutingPageFindBody {
  model: typeof ROUTING_PAGES_MODEL;
  id: string;
  fields: string[];
}

export interface RoutingPageData {
  panel: RoutingPanel;
  pageId: string;
  parentId: string | null;
  label: string;
  route: string;
  icon: string;
  svg: string;
  access: string[];
  order: number;
  status: boolean;
  _id?: string;
}

export interface RoutingPageSaveBody {
  model: typeof ROUTING_PAGES_MODEL;
  data: RoutingPageData;
}

export interface RoutingPageDeleteBody {
  model: typeof ROUTING_PAGES_MODEL;
  id: string;
}

export type RoutingPageForm = FormGroup<{
  panel: FormControl<RoutingPanel | null>;
  parentId: FormControl<string | null>;
  label: FormControl<string>;
  route: FormControl<string>;
  pageId: FormControl<string>;
  order: FormControl<number | null>;
  access: FormControl<(string | number)[]>;
  icon: FormControl<string>;
  svg: FormControl<string>;
  status: FormControl<'true' | 'false' | null>;
}>;
