import { Component, computed, inject, input, output, signal } from '@angular/core';
import { outputFromObservable, toObservable } from '@angular/core/rxjs-interop';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { finalize } from 'rxjs/operators';

import {
  PfButtonComponent,
  PfNotificationBannerComponent,
  PfSearchBarComponent,
  PfTableAction,
  PfTableActionEvent,
  PfTableColumn,
  PfTableComponent,
} from '../../../../../../shared/components';
import {
  MerchantMonitoringRules,
  MerchantMonitoringRulesData,
  MonitoringRuleList,
  PageChangeEvent,
} from '../../../../../../shared/models';
import { ApiService, DialogService, ToasterService } from '../../../../../../shared/services';
import { CsvColumn, downloadFile, paginateRows, toCsv } from '../../../../../../shared/utils';
import { AddRuleComponent } from '../add-rule/add-rule.component';
import { RuleRow, VELOCITY_MESSAGES } from '../velocity-monitoring.models';
import { VelocityMonitoringService } from '../velocity-monitoring.service';

const PAGE_SIZE = 10;

/** The entries of one rule list: search, export, edit and delete. */
@Component({
  selector: 'app-view-rules',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    AddRuleComponent,
    PfButtonComponent,
    PfNotificationBannerComponent,
    PfSearchBarComponent,
    PfTableComponent,
  ],
  templateUrl: './view-rules.component.html',
  styleUrls: ['./view-rules.component.scss'],
})
export class ViewRulesComponent {
  private readonly service = inject(VelocityMonitoringService);
  private readonly dialog = inject(DialogService);
  private readonly toaster = inject(ToasterService);

  readonly merchantId = input.required<string>();
  readonly list = input.required<MonitoringRuleList>();
  readonly title = input<string>('Rules');
  /** The rules as the tab shows them; the tab passes the saved object back after each change. */
  readonly rules = input.required<MerchantMonitoringRules>();
  readonly readOnly = input<boolean>(false);
  readonly changed = output<MerchantMonitoringRulesData>();
  readonly closed = output<void>();

  protected readonly deleting = signal(false);
  /** The nested edit form (app-add-rule) is saving. */
  protected readonly editSaving = signal(false);
  /** True while a delete or an edit is on its way; the host passes it to pf-modal [busy]. */
  readonly busy = outputFromObservable(
    toObservable(computed(() => this.deleting() || this.editSaving())),
  );
  protected readonly error = signal('');
  protected readonly page = signal(1);
  protected readonly limit = signal(PAGE_SIZE);
  protected readonly editing = signal<RuleRow | null>(null);
  protected readonly search = new FormControl('', { nonNullable: true });
  protected readonly query = signal('');

  private readonly isWhitelist = computed(() => this.list() === 'whitelistIps');
  protected readonly allRows = computed<RuleRow[]>(() =>
    this.service.rowsOf(this.rules(), this.list()),
  );
  protected readonly filtered = computed(() => {
    const query = this.query().trim().toLowerCase();
    return query
      ? this.allRows().filter((row) =>
          `${row.value} ${row.rangeEnd} ${row.status}`.toLowerCase().includes(query),
        )
      : this.allRows();
  });
  protected readonly pageRows = computed(() =>
    paginateRows(this.filtered(), this.page(), this.limit()),
  );

  protected readonly columns = computed<PfTableColumn<RuleRow>[]>(() => {
    const columns: PfTableColumn<RuleRow>[] = [
      { key: 'value', label: this.isWhitelist() ? 'IP address' : 'Value', mono: true },
    ];
    if (this.isWhitelist()) {
      columns.push({ key: 'rangeEnd', label: 'Range end', mono: true, hideOn: 'mobile' });
      columns.push({ key: 'status', label: 'Status' });
    }
    columns.push({ key: 'actions', label: '', type: 'action', align: 'right' });
    return columns;
  });
  protected readonly actions = computed<PfTableAction<RuleRow>[]>(() => {
    if (this.readOnly()) {
      return [];
    }
    const remove: PfTableAction<RuleRow> = {
      id: 'delete',
      label: 'Delete',
      icon: 'trash',
      tone: 'warning',
    };
    // A currency is replaced by deleting it and adding another.
    return this.list() === 'allowedCurrencies'
      ? [remove]
      : [{ id: 'edit', label: 'Edit', icon: 'edit' }, remove];
  });

  protected onSearch(): void {
    this.query.set(this.search.value);
    this.page.set(1);
  }

  protected onPage(event: PageChangeEvent): void {
    this.page.set(event.page);
    this.limit.set(event.limit);
  }

  protected exportCsv(): void {
    const columns: CsvColumn<RuleRow>[] = [{ key: 'value', label: 'Value' }];
    if (this.isWhitelist()) {
      columns.push({ key: 'rangeEnd', label: 'Range end' }, { key: 'status', label: 'Status' });
    }
    downloadFile(`${this.list()}.csv`, toCsv(this.filtered(), columns));
  }

  protected async onAction(event: PfTableActionEvent<RuleRow>): Promise<void> {
    this.error.set('');
    if (event.action === 'edit') {
      this.editing.set(event.row);
      return;
    }
    if (event.action !== 'delete') {
      return;
    }
    const confirmed = await this.dialog.confirm({
      title: 'Delete rule',
      message: `Delete ${event.row.value}? Payments are checked without it from now on.`,
      confirmLabel: 'Delete',
      tone: 'warning',
    });
    if (!confirmed) {
      return;
    }
    const list = this.list();
    const original = this.rules();
    this.deleting.set(true);
    this.service
      .updateRules(this.merchantId(), (rules) =>
        this.service.removeRule(rules, list, event.row, original),
      )
      .pipe(finalize(() => this.deleting.set(false)))
      .subscribe({
        next: (data) => {
          this.toaster.success(VELOCITY_MESSAGES.rulesSaved);
          this.changed.emit(data);
        },
        error: (error: unknown) =>
          this.error.set(ApiService.toApiError(error).message || 'The rule could not be deleted.'),
      });
  }

  protected onEdited(data: MerchantMonitoringRulesData): void {
    // The edit form is removed with its save finished; it may not get to report busy=false.
    this.editSaving.set(false);
    this.editing.set(null);
    this.changed.emit(data);
  }
}
