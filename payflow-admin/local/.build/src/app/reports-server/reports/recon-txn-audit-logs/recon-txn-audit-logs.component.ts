import { DatePipe } from '@angular/common';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, finalize, takeUntil, timeout } from 'rxjs';

import { VmsTableComponent, TableColumn } from '../../../shared/components/data-components/vms-table/vms-table.component';
import { VmsButtonComponent } from '../../../shared/components/forms-components/vms-button/vms-button.component';
import { VmsInputComponent } from '../../../shared/components/forms-components/vms-input/vms-input.component';
import { VmsSelectComponent, VmsSelectOption } from '../../../shared/components/forms-components/vms-select/vms-select.component';
import { VmsFiltersComponent, FilterList } from '../../../shared/components/navigation-components/vms-filters/vms-filters.component';
import { VmsPaginationComponent } from '../../../shared/components/navigation-components/vms-pagination/vms-pagination.component';

import { ApiService } from '../../../shared/services/api.service';
import { SimpleAccessService } from '../../../shared/services/simpleaccess.service';
import { environment } from '../../../../environments/environment';

interface ReconTxnAuditLogsFilters {
  from_date: string;
  to_date: string;
  transaction_id: string;
  merchant_order_token: string;
  mid: string;
  terminal_id: string;
  push_status: string;
}

@Component({
  selector: 'app-recon-txn-audit-logs',
  standalone: true,
  imports: [FormsModule, VmsTableComponent, VmsButtonComponent, VmsInputComponent, VmsSelectComponent, VmsFiltersComponent, VmsPaginationComponent],
  providers: [DatePipe],
  templateUrl: './recon-txn-audit-logs.component.html',
  styleUrls: ['./recon-txn-audit-logs.component.scss']
})
export class ReconTxnAuditLogsComponentWrapper implements OnInit, OnDestroy {
  private readonly apiService = inject(ApiService);
  private readonly simpleAccessService = inject(SimpleAccessService);
  private readonly datePipe = inject(DatePipe);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  readonly vmsFilters = viewChild(VmsFiltersComponent);

  readonly API_URL = environment.apiUrl;

  isLoading = false;
  exportAccess = false;

  items: any[] = [];
  tableData: any[] = [];

  paginator = {
    page: 1,
    pageSize: 10,
    total: 0
  };

  filterList: FilterList[] = [];

  filters: ReconTxnAuditLogsFilters = {
    from_date: '',
    to_date: '',
    transaction_id: '',
    merchant_order_token: '',
    mid: '',
    terminal_id: '',
    push_status: ''
  };

  pushStatusOptions: VmsSelectOption[] = [
    { id: 'SUCCESS', itemName: 'Success' },
    { id: 'UPDATED', itemName: 'Updated' },
    { id: 'FAILED', itemName: 'Failed' }
  ];

  selectedPushStatus: VmsSelectOption | null = null;

  tableColumns: TableColumn[] = [
    { key: 'transaction_id', label: 'Transaction ID' },
    { key: 'merchant_order_token', label: 'Merchant Order Token' },
    { key: 'mid', label: 'Merchant ID (MID)' },
    { key: 'terminal_id', label: 'Terminal ID' },
    { key: 'amount', label: 'Amount', type: 'number' },
    { key: 'currency', label: 'Currency' },
    { key: 'redeem_point', label: 'Redeem Points', type: 'number' },
    { key: 'redeem_amount', label: 'Redeem Amount', type: 'number' },
    { key: 'status_code', label: 'Status Code' },
    { key: 'status', label: 'Status' },
    { key: 'txn_datetime', label: 'Transaction DateTime', type: 'date', filterFormat: 'dd/MM/yyyy HH:mm:ss' },
    { key: 'push_status', label: 'Push Status' },
    { key: 'message', label: 'Message' },
    { key: 'createdAt', label: 'Created Date', type: 'date', filterFormat: 'dd/MM/yyyy HH:mm:ss' }
  ];

  ngOnInit(): void {
    this.simpleAccessService
      .getData('Reports', 'Recon Transaction Audit Logs')
      .pipe(takeUntil(this.destroy$))
      .subscribe((data) => {
        this.exportAccess = !!data?.access?.includes('Export');
      });

    this.initializeFilters();
    this.fetchReconTxnLogs();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  onVmsFilterChange(filterValues: Record<string, unknown>): void {
    const dateRange = filterValues['dateRange'] as { start?: string; end?: string } | undefined;
    if (dateRange?.start && dateRange?.end) {
      this.filters.from_date = this.convertDateFormat(dateRange.start);
      this.filters.to_date = this.convertDateFormat(dateRange.end);
    } else {
      this.filters.from_date = '';
      this.filters.to_date = '';
    }
  }

  onPushStatusChange(option: VmsSelectOption | null): void {
    this.selectedPushStatus = option;
    this.filters.push_status = option?.id ?? '';
  }

  onSearch(): void {
    this.paginator.page = 1;
    this.fetchReconTxnLogs();
  }

  onReset(): void {
    this.filters = {
      from_date: '',
      to_date: '',
      transaction_id: '',
      merchant_order_token: '',
      mid: '',
      terminal_id: '',
      push_status: ''
    };
    this.selectedPushStatus = null;
    this.vmsFilters()?.resetFilters();
    this.initializeFilters();
    this.paginator.page = 1;
    this.fetchReconTxnLogs();
  }

  onPageChange(event: { page: number; pageSize: number }): void {
    this.paginator.page = event.page;
    this.paginator.pageSize = event.pageSize;
    this.fetchReconTxnLogs();
  }

  onDownload(): void {
    const query = new URLSearchParams();

    if (this.filters.from_date) query.set('from_date', this.filters.from_date);
    if (this.filters.to_date) query.set('to_date', this.filters.to_date);
    if (this.filters.transaction_id) query.set('transaction_id', this.filters.transaction_id.trim());
    if (this.filters.merchant_order_token) query.set('merchant_order_token', this.filters.merchant_order_token.trim());
    if (this.filters.mid) query.set('mid', this.filters.mid.trim());
    if (this.filters.terminal_id) query.set('terminal_id', this.filters.terminal_id.trim());
    if (this.filters.push_status) query.set('push_status', this.filters.push_status);

    const url = `${this.API_URL}/reports/view/recon-txn-audit-logs/download?${query.toString()}`;
    window.open(url, '_blank');
  }

  private fetchReconTxnLogs(): void {
    this.isLoading = true;
    this.cdr.detectChanges();

    const requestBody = {
      page: this.paginator.page,
      pagesize: this.paginator.pageSize,
      filters: {
        from_date: this.filters.from_date,
        to_date: this.filters.to_date,
        transaction_id: this.filters.transaction_id.trim(),
        merchant_order_token: this.filters.merchant_order_token.trim(),
        mid: this.filters.mid.trim(),
        terminal_id: this.filters.terminal_id.trim(),
        push_status: this.filters.push_status
      }
    };

    this.apiService.post(`${this.API_URL}/reports/view/recon-txn-audit-logs/list`, requestBody)
      .pipe(
        timeout(30000),
        takeUntil(this.destroy$),
        finalize(() => {
          this.isLoading = false;
          this.cdr.detectChanges();
        })
      )
      .subscribe({
        next: (response: any) => {
          const payload = response?.data?.items
            ? response.data
            : (response?.items ? response : (response?.data || {}));

          this.items = payload?.items || [];
          this.paginator.total = payload?.total || response?.pagination?.totalItems || 0;

          this.tableData = this.items.map((item: any) => ({
            id: item._id,
            transaction_id: item.transaction_id || '-',
            merchant_order_token: item.merchant_order_token || '-',
            mid: item.mid || '-',
            terminal_id: item.terminal_id || '-',
            amount: item.amount != null ? item.amount / 100 : 0,
            currency: item.currency || '-',
            redeem_point: item.redeem_point ?? 0,
            redeem_amount: item.redeem_amount != null ? item.redeem_amount / 100 : 0,
            status_code: item.status_code || '-',
            status: item.status || '-',
            txn_datetime: item.txn_datetime,
            push_status: item.push_status || '-',
            message: item.message || '-',
            createdAt: item.createdAt
          }));

          this.cdr.detectChanges();
        },
        error: () => {
          this.items = [];
          this.tableData = [];
          this.paginator.total = 0;
          this.cdr.detectChanges();
        }
      });
  }

  private initializeFilters(): void {
    this.filterList = [
      {
        label: 'Date Range',
        key: 'dateRange',
        config: {
          type: 'date',
          isMulti: false,
          range: true,
          maxDate: new Date()
        },
        data: []
      }
    ];
  }

  private convertDateFormat(dateString: string): string {
    const [day, month, year] = dateString.split('/');
    if (!day || !month || !year) {
      return this.datePipe.transform(dateString, 'yyyy-MM-dd') || '';
    }
    return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  }
}
