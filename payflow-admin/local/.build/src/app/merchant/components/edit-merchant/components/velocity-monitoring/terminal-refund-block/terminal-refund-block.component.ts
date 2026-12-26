import { Component, DestroyRef, Input, OnInit, computed, inject, output, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Observable, catchError, expand, forkJoin, map, of, reduce } from 'rxjs';
import { VmsButtonComponent } from '../../../../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsSpinnerComponent } from '../../../../../../shared/components/ui-components/vms-spinner/vms-spinner.component';
import { VmsTableComponent, TableColumn, TableRow, ActionOption } from '../../../../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsPaginationComponent } from '../../../../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';
import { VmsConfirmationDialogComponent, ConfirmationConfig } from '../../../../../../shared/components/notification-components/vms-confirmation-dialog/vms-confirmation-dialog.component';
import { ApiService } from '../../../../../../shared/services/api.service';

/** Row as returned by GET /merchant/terminals/refund-block/byid/:merchantId. */
interface RefundBlockTerminal {
  _id: string;
  name: string;
  api_key: string;
  status: string;
  refund_blocked: boolean;
  refund_blocked_at: string | null;
}

// Stored terminal status codes (shared with the Terminals tab) → labels shown here.
const STATUS_LABELS: Record<string, string> = { A: 'Approved', R: 'Suspended', S: 'Suspended' };
/** The list endpoint returns at most this many terminals per page. */
const FETCH_PAGE_SIZE = 100;

/**
 * Velocity & Monitoring → Block Terminal Refund. Works like the other velocity rules:
 *
 *   mode="add"  (Add Rules)  — pick one or more of the merchant's terminals and block their refunds.
 *   mode="view" (View Rules) — the terminals whose refunds are blocked; Remove unblocks one.
 *
 * A blocked terminal makes the hosted page refuse refunds for every order created with that
 * terminal's API key. Payments on the terminal are not affected.
 */
@Component({
  selector: 'app-terminal-refund-block',
  imports: [VmsButtonComponent, VmsSelectComponent, VmsSpinnerComponent, VmsTableComponent, VmsPaginationComponent, VmsConfirmationDialogComponent],
  templateUrl: './terminal-refund-block.component.html',
  styleUrl: './terminal-refund-block.component.scss'
})
export class TerminalRefundBlockComponent implements OnInit {
  @Input() merchantId = '';
  @Input() mode: 'add' | 'view' = 'view';
  /** Without edit access View Rules is read-only (no Remove action). */
  @Input() editAccess = false;

  readonly onCancel = output<void>(); // NOSONAR
  /** Result of an add or a remove, for the parent's toast and rule count. */
  readonly onSave = output<{ status: boolean; message: string }>(); // NOSONAR

  private readonly apiService = inject(ApiService);
  private readonly destroyRef = inject(DestroyRef);

  readonly isLoading = signal(false);
  readonly isSaving = signal(false);

  // ── Add Rules ────────────────────────────────────────────────────────────────
  /** Terminals that are not blocked yet. */
  readonly terminalOptions = signal<VmsSelectOption[]>([]);
  readonly selectedTerminals = signal<VmsSelectOption[]>([]);

  // ── View Rules ───────────────────────────────────────────────────────────────
  readonly columns: TableColumn[] = [
    { key: 'name', label: 'Terminal Name', descp_key: 'status_label' },
    { key: 'api_key', label: 'API Key' },
    { key: 'refund_blocked_at', label: 'Blocked On', type: 'date', filterFormat: 'dd MMM yyyy, hh:mm a' }
  ];
  readonly removeOptions: ActionOption[] = [{ label: 'Remove', icon: 'delete' }];
  /** Every blocked terminal of the merchant; the table shows one page of it. */
  readonly rules = signal<TableRow[]>([]);
  readonly currentPage = signal(1);
  readonly pageSize = signal(10);
  readonly pagedRules = computed(() => {
    const start = (this.currentPage() - 1) * this.pageSize();
    return this.rules().slice(start, start + this.pageSize());
  });

  showDeleteConfirm = false;
  deleteConfirmConfig: ConfirmationConfig = {
    title: 'Remove Rule',
    message: 'Are you sure you want to remove this rule? Refunds will be allowed again for this terminal.',
    confirmText: 'Remove',
    cancelText: 'Cancel',
    type: 'warning',
    showIcon: true
  };
  private pendingDeleteRow: TableRow | null = null;

  ngOnInit(): void {
    this.load();
  }

  /** Add Rules lists the terminals that can still be blocked; View Rules lists the blocked ones. */
  load(): void {
    if (!this.merchantId) return;
    this.isLoading.set(true);
    this.fetchTerminals(this.mode === 'view')
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: terminals => {
          if (this.mode === 'view') {
            this.rules.set(terminals.map(t => this.toRow(t)));
            // Stay on a page that still exists after a rule was removed.
            const lastPage = Math.max(1, Math.ceil(terminals.length / this.pageSize()));
            if (this.currentPage() > lastPage) this.currentPage.set(lastPage);
          } else {
            this.terminalOptions.set(terminals.map(t => ({
              id: t._id,
              itemName: t.api_key ? `${t.name || 'Terminal'} (${t.api_key})` : t.name || 'Terminal'
            })));
          }
          this.isLoading.set(false);
        },
        error: (err: any) => {
          this.isLoading.set(false);
          this.onSave.emit({ status: false, message: err?.error?.message || err?.message || 'Failed to load terminals' });
        }
      });
  }

  // ── Add Rules ────────────────────────────────────────────────────────────────

  onTerminalSelectionChange(selected: VmsSelectOption[] | VmsSelectOption | null): void {
    this.selectedTerminals.set(Array.isArray(selected) ? selected : selected ? [selected] : []);
  }

  /** Blocks refunds for every selected terminal (one request per terminal). */
  add(): void {
    const selected = this.selectedTerminals();
    if (!this.editAccess || !this.merchantId || this.isSaving() || selected.length === 0) return;
    this.isSaving.set(true);

    forkJoin(selected.map(option => this.setBlocked(String(option.id), true, option.itemName)))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(results => {
        this.isSaving.set(false);
        const failed = results.filter(r => !r.ok);
        if (failed.length === 0) {
          this.selectedTerminals.set([]);
          this.onSave.emit({ status: true, message: 'Rule added successfully' });
          this.onCancel.emit();
          return;
        }
        // Keep the modal open with only the failed terminals still selected, so Add can be retried.
        const failedIds = new Set(failed.map(r => r.terminalId));
        this.selectedTerminals.set(selected.filter(option => failedIds.has(String(option.id))));
        this.onSave.emit({ status: false, message: `Could not add ${failed.map(r => r.name).join(', ')}: ${failed[0].message}` });
        this.load();
      });
  }

  // ── View Rules ───────────────────────────────────────────────────────────────

  onPageChange(event: { page: number; pageSize: number }): void {
    this.pageSize.set(event.pageSize);
    this.currentPage.set(event.page);
  }

  onTableAction(event: { option?: ActionOption; row?: TableRow }): void {
    if (!this.editAccess || event?.option?.label !== 'Remove' || !event.row) return;
    this.pendingDeleteRow = event.row;
    this.showDeleteConfirm = true;
  }

  onConfirmDelete(): void {
    this.showDeleteConfirm = false;
    const row = this.pendingDeleteRow;
    this.pendingDeleteRow = null;
    if (!row || this.isSaving()) return;
    this.isSaving.set(true);

    this.setBlocked(String(row.id), false, String(row['name'] || 'terminal'))
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(result => {
        this.isSaving.set(false);
        this.onSave.emit(result.ok
          ? { status: true, message: 'Rule deleted successfully' }
          : { status: false, message: result.message });
        this.load();
      });
  }

  onCancelDelete(): void {
    this.showDeleteConfirm = false;
    this.pendingDeleteRow = null;
  }

  close(): void {
    this.onCancel.emit();
  }

  // ── helpers ──────────────────────────────────────────────────────────────────

  /** All of the merchant's blocked (or not yet blocked) terminals, across the endpoint's pages. */
  private fetchTerminals(blocked: boolean): Observable<RefundBlockTerminal[]> {
    const fetchPage = (page: number) => this.apiService.get(
      `/merchant/terminals/refund-block/byid/${this.merchantId}?blocked=${blocked}&page=${page}&pagesize=${FETCH_PAGE_SIZE}`
    );
    return fetchPage(1).pipe(
      expand((res: any) => {
        const pagination = res?.pagination;
        return pagination && pagination.currentPage < pagination.totalPages ? fetchPage(pagination.currentPage + 1) : EMPTY;
      }),
      reduce((all: RefundBlockTerminal[], res: any) => all.concat(Array.isArray(res?.data?.terminals) ? res.data.terminals : []), [])
    );
  }

  /** One block/unblock request; never errors, so several can run together and report separately. */
  private setBlocked(terminalId: string, blocked: boolean, name: string): Observable<{ terminalId: string; name: string; ok: boolean; message: string }> {
    return this.apiService.post(`/merchant/terminals/refund-block/${this.merchantId}`, { terminal_id: terminalId, blocked }).pipe(
      map((res: any) => ({
        terminalId,
        name,
        ok: res?.status === true,
        message: res?.status === true ? '' : res?.message || 'Failed to update terminal'
      })),
      catchError((err: any) => of({
        terminalId,
        name,
        ok: false,
        message: err?.error?.message || err?.message || 'Failed to update terminal'
      }))
    );
  }

  private toRow(t: RefundBlockTerminal): TableRow {
    return {
      id: t._id,
      name: t.name || '-',
      api_key: t.api_key || '-',
      status_label: STATUS_LABELS[t.status] ?? t.status ?? '-',
      refund_blocked_at: t.refund_blocked_at
    };
  }
}
