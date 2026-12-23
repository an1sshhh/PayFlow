import { Pagination } from '../models/common.model';

/** A page of rows cut from a list held in memory. */
export interface RowsPage<T> {
  rows: T[];
  pagination: Pagination;
}

/** Cuts one page out of rows held in memory; the page is clamped to the last one. */
export function paginateRows<T>(rows: readonly T[], page: number, limit: number): RowsPage<T> {
  const totalItems = rows.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / limit));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const start = (currentPage - 1) * limit;
  return {
    rows: rows.slice(start, start + limit),
    pagination: { currentPage, limit, totalPages, totalItems },
  };
}
