/**
 * Masters > Role Management: panel roles (name, description, status) and the per-page access
 * each role grants (View, Edit, Delete, Export ... per menu parent and child).
 *
 * Planned endpoints:
 *   POST base/filter            { model: 'role', filters, sortby: 'updatedAt', page, pagesize, sortdirection, fields }
 *   POST base/find/data/byid    { id, model: 'role', fields: ['status', 'name', 'desc', 'access'] }
 *   GET  auth/get/access/roles  every menu page with the actions it offers (permission master)
 *   POST base/create            { model: 'role', data: { _id?, name, desc, status, access } }
 *   POST base/delete            { model: 'role', id }
 */

export const ROLE_MODEL = 'role';

export type RoleStatusValue = 'true' | 'false';

/** One action of a page and whether the role grants it. */
export interface RoleAccessAction {
  name: string;
  access: boolean;
}

/** A menu child (page) in the role's access tree. */
export interface RoleAccessChild {
  title: string;
  route: string;
  order: number;
  icon: string;
  pageId: string;
  parentId: string | null;
  isParent: false;
  access: RoleAccessAction[];
}

/** A menu parent in the role's access tree, with its own actions and its children. */
export interface RoleAccessParent {
  title: string;
  route: string;
  order: number;
  icon: string;
  pageId: string;
  parentId: string | null;
  isParent: boolean;
  access: RoleAccessAction[];
  children: RoleAccessChild[];
}

/** A role as the list shows it. */
export interface RoleRow {
  _id: string;
  name: string;
  desc: string;
  status: boolean;
  statusLabel: 'Active' | 'Suspended';
}

/** A role with its saved access tree. */
export interface RoleRecord {
  _id: string;
  name: string;
  desc: string;
  status: boolean;
  access: RoleAccessParent[];
}

export interface RoleFilterValue {
  name: string;
  status: RoleStatusValue | null;
}

/** Body of the list endpoint. `name` is a `/text/` pattern. */
export interface RoleFilterBody {
  model: typeof ROLE_MODEL;
  filters: { name?: string; status?: boolean };
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
}

export interface RolePage {
  rows: RoleRow[];
  total: number;
}

export interface RoleFindBody {
  id: string;
  model: typeof ROLE_MODEL;
  fields: string[];
}

/** What the role form edits (the access tree is edited separately). */
export interface RoleFormValue {
  name: string;
  desc: string;
  status: RoleStatusValue;
}

export interface RoleSaveBody {
  model: typeof ROLE_MODEL;
  data: {
    _id?: string;
    name: string;
    desc: string;
    status: boolean;
    access: RoleAccessParent[];
  };
}

export interface RoleDeleteBody {
  model: typeof ROLE_MODEL;
  id: string;
}

/** Result of loading the editor: the tree, plus whether the permission master was unavailable. */
export interface RoleEditorData {
  record: RoleRecord | null;
  tree: RoleAccessParent[];
  /** The permission master could not be read; the tree holds only the role's saved access. */
  masterMissing: boolean;
}
