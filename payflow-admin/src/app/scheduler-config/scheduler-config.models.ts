/** Configurations > Scheduler Configuration: the runs of the scheduler, newest first. */

/** One scheduler run as the API stores it. */
export interface SchedulerRun {
  _id: string;
  createdAt?: string | null;
  updatedAt?: string | null;
  /** Milliseconds (number) or a ready-made text. */
  finishedIn?: number | string | null;
  orders?: number | null;
  status?: string | null;
  name?: string | null;
  interval?: string | null;
}

/** A run as the table shows it. */
export interface SchedulerRunRow {
  _id: string;
  createdAt: string | null;
  finishedIn: string;
  orders: number | null;
  status: string;
  statusLabel: string;
}

/** Body of the generic list endpoint. */
export interface SchedulerFilterBody {
  model: 'webhook';
  filters: Record<string, string>;
  sortby: string;
  page: number;
  pagesize: number;
  sortdirection: 1 | -1;
  fields: string[];
}

/** The list endpoint answers `data: { items, total }`, `data: items[]`, or the bare `{ items, total }`. */
export interface SchedulerFilterData {
  items?: SchedulerRun[];
  total?: number;
}

export interface SchedulerRunPage {
  items: SchedulerRun[];
  total: number;
}
