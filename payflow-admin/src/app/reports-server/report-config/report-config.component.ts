import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { FormArray, FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { Subject, takeUntil } from 'rxjs';

import { ActionOption, PfTableComponent, PfTabsComponent, TableColumn, TableRow } from '../../ui/data';
import { PfCheckboxComponent, PfInputComponent, PfSearchBarComponent, PfSelectComponent, PfSelectOption, PfSwitchComponent } from '../../ui/forms';
import { PfIconComponent } from '../../ui/icon/icon.component';
import {
  ConfirmationConfig, PfAlertComponent, PfBadgeComponent, PfButtonComponent, PfConfirmationDialogComponent, PfModalComponent, PfToastComponent,
} from '../../ui/layout';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import {
  PAYMENT_TRANSACTIONS_REPORT,
  ReportFieldSpec,
  ReportSectionId,
  ReportSectionSpec,
  ReportSummaryInput,
  ReportTemplate,
  ReportTemplateInput,
  ReportTemplateKind,
  ReportTemplateService,
  SummaryCatalog,
  SummaryDimensionSpec,
  SummaryMeasureSpec,
  SummaryOrderDirection,
} from '../services/report-template.service';

interface FieldGroup {
  name: string;
  fields: ReportFieldSpec[];
}

/** One group-by field or total picked for a summary (label blank = catalog default). */
export interface SummaryPick {
  key: string;
  defaultLabel: string;
  label: string;
}

const MAX_GROUP_BY = 6;
const MAX_ORDER_BY = 3;

/** One sort key being edited: a group-by field or total of this summary. */
export interface SummaryOrderPick {
  key: string;
  direction: SummaryOrderDirection;
}

type ToastType = 'success' | 'error' | 'warning' | 'info';

/** Shape of one column's reactive FormGroup. */
interface ColumnFormValue {
  key: string;
  defaultLabel: string;
  defaultWidth: number;
  group: string;
  masked: boolean;
  label: string;
  width: number | string | null;
}

/** Validates that a width is blank or within the 60–600 range. */
function widthRangeValidator(control: { value: number | string | null }): { [key: string]: boolean } | null {
  const value = control.value;
  if (value === null || value === '') return null;
  const num = Number(value);
  return num >= 60 && num <= 600 ? null : { widthRange: true };
}

@Component({
  selector: 'app-report-config',
  standalone: true,
  imports: [
    FormsModule,
    NgTemplateOutlet,
    PfAlertComponent,
    PfBadgeComponent,
    PfButtonComponent,
    PfConfirmationDialogComponent,
    PfCheckboxComponent,
    PfIconComponent,
    PfInputComponent,
    PfModalComponent,
    PfSearchBarComponent,
    PfSelectComponent,
    PfSwitchComponent,
    PfTableComponent,
    PfTabsComponent,
    PfToastComponent,
    ReactiveFormsModule,
  ],
  templateUrl: './report-config.component.html',
  styleUrls: ['./report-config.component.scss'],
})
export class ReportConfigComponent implements OnInit, OnDestroy {
  private readonly templateService = inject(ReportTemplateService);
  private readonly accessService = inject(SimpleAccessService);
  private readonly fb = inject(FormBuilder);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroy$ = new Subject<void>();

  readonly reportType = PAYMENT_TRANSACTIONS_REPORT;
  readonly reportName = 'Payment Transaction Report';

  private static readonly STATUS_COLUMN: TableColumn = {
    key: 'statusLabel',
    label: 'Status',
    width: '110px',
    type: 'badge',
    badgeMapping: { colors: { Active: 'green', Inactive: 'grey' } },
  };

  /** Report sections: what each one shows is the point, so its section is the second column. */
  readonly sectionTableColumns: TableColumn[] = [
    { key: 'name', label: 'Template', width: '240px' },
    ReportConfigComponent.STATUS_COLUMN,
    { key: 'description', label: 'Description', width: '360px', card: 'summary' },
    { key: 'updatedOn', label: 'Updated', width: '170px', card: 'detail' },
  ];

  /** Column sets: how many columns it has is the point. */
  readonly columnTableColumns: TableColumn[] = [
    { key: 'name', label: 'Template', width: '240px' },
    ReportConfigComponent.STATUS_COLUMN,
    { key: 'contents', label: 'Columns', width: '120px', type: 'number', card: 'summary' },
    { key: 'description', label: 'Description', width: '360px', card: 'summary' },
    { key: 'updatedOn', label: 'Updated', width: '170px', card: 'detail' },
  ];

  /** Summaries: what each groups by and totals is the point. */
  readonly summaryTableColumns: TableColumn[] = [
    { key: 'name', label: 'Template', width: '220px' },
    ReportConfigComponent.STATUS_COLUMN,
    { key: 'groupBy', label: 'Group by', width: '320px', card: 'summary' },
    { key: 'totals', label: 'Totals', width: '240px' },
    { key: 'description', label: 'Description', width: '260px' },
    { key: 'updatedOn', label: 'Updated', width: '170px', card: 'detail' },
  ];

  private static readonly ROW_ACTIONS: ActionOption[] = [{ label: 'Edit', icon: 'edit' }, { label: 'Delete', icon: 'trash' }];
  private static readonly NO_ACTIONS: ActionOption[] = [];
  readonly directions: PfSelectOption[] = [{ id: 'asc', itemName: 'Ascending' }, { id: 'desc', itemName: 'Descending' }];

  templates: ReportTemplate[] = [];
  summaryRows: TableRow[] = [];
  sectionRows: TableRow[] = [];
  columnRows: TableRow[] = [];
  /** 0 = Report sections, 1 = Column sets, 2 = Summaries. The tab also decides what "Add" creates. */
  activeTab = 0;
  isLoading = true;
  editAccess = false;

  // Editor
  isModalOpen = false;
  isSaving = false;
  editingId: string | null = null;
  /** Editing the Default template: it is always active and can't be deleted. */
  editingDefault = false;
  form: FormGroup = this.buildForm();
  fieldSearch = '';
  measureSearch = '';
  /** Group names the user has collapsed in the "Available columns" picker. */
  private readonly collapsedGroups = new Set<string>();
  private catalog: ReportFieldSpec[] = [];
  sections: ReportSectionSpec[] = [];
  summaryCatalog: SummaryCatalog = { dimensions: [], measures: [], defaultMeasures: [] };
  /** The summary being edited, in column order. */
  summaryGroupBy: SummaryPick[] = [];
  summaryMeasures: SummaryPick[] = [];
  summaryOrderBy: SummaryOrderPick[] = [];
  readonly maxOrderBy = MAX_ORDER_BY;
  isCatalogLoading = false;

  // Delete confirmation
  deleteTarget: ReportTemplate | null = null;
  isDeleting = false;

  // Toast
  showToast = false;
  toastMessage = '';
  toastType: ToastType = 'success';

  ngOnInit(): void {
    this.accessService.getData('Reports Server', 'Report Config').pipe(takeUntil(this.destroy$)).subscribe(data => {
      this.editAccess = data?.access?.includes('Edit') ?? false;
      this.cdr.detectChanges();
    });
    this.loadTemplates();
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  // ── List ──────────────────────────────────────────────────────────────────

  loadTemplates(): void {
    this.isLoading = true;
    this.templateService.list(this.reportType).pipe(takeUntil(this.destroy$)).subscribe({
      next: templates => {
        this.templates = templates;
        this.buildRows();
        this.isLoading = false;
        this.cdr.detectChanges();
      },
      error: err => {
        this.isLoading = false;
        this.cdr.detectChanges();
        this.notify('error', err?.message || 'Failed to load templates');
      },
    });
  }

  private get sectionTemplates(): ReportTemplate[] {
    return this.templates.filter(t => t.kind === 'section');
  }

  private get columnTemplates(): ReportTemplate[] {
    return this.templates.filter(t => t.kind === 'columns');
  }

  private get summaryTemplates(): ReportTemplate[] {
    return this.templates.filter(t => t.kind === 'summary');
  }

  /** Tab labels carry the counts, so the split is visible without opening each tab. */
  get tabsList(): { label: string }[] {
    return [
      { label: `Report sections (${this.sectionTemplates.length})` },
      { label: `Column sets (${this.columnTemplates.length})` },
      { label: `Summaries (${this.summaryTemplates.length})` },
    ];
  }

  /** Column sets and Summaries can be added; report sections are pre-seeded and can't be created. */
  get addLabel(): string {
    return this.activeTab === 2 ? 'Add summary' : 'Add column set';
  }

  get rowActions(): ActionOption[] {
    return this.editAccess ? ReportConfigComponent.ROW_ACTIONS : ReportConfigComponent.NO_ACTIONS;
  }

  private buildRows(): void {
    this.sectionRows = this.sectionTemplates.map(t => this.toRow(t));
    this.columnRows = this.columnTemplates.map(t => this.toRow(t));
    this.summaryRows = this.summaryTemplates.map(t => this.toRow(t));
  }

  private toRow(t: ReportTemplate): TableRow {
    return {
      id: t._id,
      name: t.isDefault ? `${t.name} (default)` : t.name,
      description: t.description || '-',
      contents: t.kind === 'section'
        ? (this.sections.find(sec => sec.id === t.section)?.label ?? t.section)
        : String(t.columns?.length ?? 0),
      // Templates saved before summaries existed have no `summary` block.
      groupBy: (t.summary?.groupBy ?? []).map(item => item.label).join(' › ') || '-',
      totals: (t.summary?.measures ?? []).map(item => item.label).join(', ') || '-',
      statusLabel: t.status === 'active' ? 'Active' : 'Inactive',
      updatedOn: t.updatedAt ? new Date(t.updatedAt).toLocaleString() : '-',
    };
  }

  onActionClicked(event: { option: { label: string }; row: TableRow }): void {
    const template = this.templates.find(t => t._id === event.row.id);
    if (!template) return;
    if (event.option.label === 'Edit') this.openEdit(template);
    else if (event.option.label === 'Delete') {
      if (template.isDefault) {
        this.notify('error', "The default template can't be deleted. Edit its columns instead.");
        return;
      }
      this.deleteTarget = template;
    }
  }

  // ── Form ──────────────────────────────────────────────────────────────────

  private buildForm(): FormGroup {
    return this.fb.group({
      kind: ['section' as ReportTemplateKind],
      section: ['' as ReportSectionId | ''],
      name: ['', [Validators.required, Validators.maxLength(60)]],
      description: ['', [Validators.maxLength(300)]],
      active: [true],
      sort_order: [0],
      columns: this.fb.array([]),
    });
  }

  get isSection(): boolean {
    return this.form.get('kind')?.value === 'section';
  }

  get isSummary(): boolean {
    return this.form.get('kind')?.value === 'summary';
  }

  get editorNoun(): string {
    if (this.isSection) return 'report section';
    return this.isSummary ? 'summary' : 'column set';
  }

  get selectedSectionInfo(): ReportSectionSpec | undefined {
    return this.sections.find(sec => sec.id === this.form.get('section')?.value);
  }

  /** The columns FormArray, typed for template access. */
  get columns(): FormArray<FormGroup> {
    return this.form.get('columns') as FormArray<FormGroup>;
  }

  private buildColumnGroup(value: ColumnFormValue): FormGroup {
    return this.fb.group({
      key: [value.key],
      defaultLabel: [value.defaultLabel],
      defaultWidth: [value.defaultWidth],
      group: [value.group],
      masked: [value.masked],
      label: [value.label],
      width: [value.width, [widthRangeValidator]],
    });
  }

  /** What gets created follows the open tab; a template keeps its type once saved. */
  openCreate(): void {
    this.editingId = null;
    this.editingDefault = false;
    this.form = this.buildForm();
    const kinds: ReportTemplateKind[] = ['section', 'columns', 'summary'];
    this.form.patchValue({ kind: kinds[this.activeTab] ?? 'columns' });
    this.summaryGroupBy = [];
    this.summaryMeasures = [];
    this.summaryOrderBy = [];
    this.openEditor();
    this.seedDefaultMeasures();
  }

  openEdit(template: ReportTemplate): void {
    this.editingId = template._id;
    this.editingDefault = template.isDefault;
    this.form = this.buildForm();
    this.form.patchValue({
      kind: template.kind,
      section: template.section,
      name: template.name,
      description: template.description,
      active: template.status === 'active',
      sort_order: template.sort_order,
    });
    template.columns.forEach(col =>
      this.columns.push(
        this.buildColumnGroup({
          key: col.key,
          defaultLabel: col.field.label,
          defaultWidth: col.field.width,
          group: col.field.group,
          masked: !!col.field.mask,
          label: col.customLabel,
          width: col.customWidth,
        }),
      ),
    );
    this.summaryGroupBy = template.summary.groupBy.map(item => this.toPick(item.key, item.spec.label, item.customLabel));
    this.summaryMeasures = template.summary.measures.map(item => this.toPick(item.key, item.spec.label, item.customLabel));
    this.summaryOrderBy = (template.summary.orderBy ?? []).map(o => ({ key: o.key, direction: o.direction }));
    if (template.isDefault) this.form.get('active')?.disable();
    this.openEditor();
  }

  private openEditor(): void {
    this.fieldSearch = '';
    this.measureSearch = '';
    this.isModalOpen = true;
    if (this.catalog.length === 0 || this.sections.length === 0 || this.summaryCatalog.dimensions.length === 0) this.loadCatalog();
  }

  private loadCatalog(): void {
    this.isCatalogLoading = true;
    this.templateService.catalog().pipe(takeUntil(this.destroy$)).subscribe({
      next: catalog => {
        this.catalog = catalog.fields;
        this.sections = catalog.sections;
        this.summaryCatalog = catalog.summary;
        this.seedDefaultMeasures();
        this.buildRows();
        this.isCatalogLoading = false;
        this.cdr.detectChanges();
      },
      error: err => {
        this.isCatalogLoading = false;
        this.cdr.detectChanges();
        this.notify('error', err?.message || 'Failed to load the column list');
      },
    });
  }

  // ── Summary editor ────────────────────────────────────────────────────────

  private toPick(key: string, defaultLabel: string, label: string): SummaryPick {
    return { key, defaultLabel, label };
  }

  /** A new summary starts with the catalog's default totals (Transaction Count, Total Amount). */
  private seedDefaultMeasures(): void {
    if (this.editingId || !this.isSummary || this.summaryMeasures.length > 0) return;
    this.summaryMeasures = this.summaryCatalog.defaultMeasures
      .map(key => this.summaryCatalog.measures.find(m => m.key === key))
      .filter((m): m is SummaryMeasureSpec => !!m)
      .map(m => this.toPick(m.key, m.label, ''));
  }

  /** Group-by fields matching the search, grouped (Merchant, Transaction, Date ...). */
  get dimensionGroups(): { name: string; items: SummaryDimensionSpec[] }[] {
    const term = this.fieldSearch.trim().toLowerCase();
    const groups = new Map<string, SummaryDimensionSpec[]>();
    for (const dim of this.summaryCatalog.dimensions) {
      if (term && !`${dim.label} ${dim.group}`.toLowerCase().includes(term)) continue;
      const list = groups.get(dim.group) ?? [];
      list.push(dim);
      groups.set(dim.group, list);
    }
    return [...groups.entries()].map(([name, items]) => ({ name, items }));
  }

  isGroupByAdded(key: string): boolean {
    return this.summaryGroupBy.some(p => p.key === key);
  }

  isMeasureAdded(key: string): boolean {
    return this.summaryMeasures.some(p => p.key === key);
  }

  addGroupBy(dim: SummaryDimensionSpec): void {
    if (this.isGroupByAdded(dim.key)) return;
    if (this.summaryGroupBy.length >= MAX_GROUP_BY) {
      this.notify('error', `A summary can group by at most ${MAX_GROUP_BY} fields.`);
      return;
    }
    this.summaryGroupBy = [...this.summaryGroupBy, this.toPick(dim.key, dim.label, '')];
  }

  /** Ticking a total adds it (after the ones already shown); unticking removes it. */
  toggleMeasure(measure: SummaryMeasureSpec, checked: boolean): void {
    if (checked) this.addMeasure(measure);
    else {
      this.summaryMeasures = this.summaryMeasures.filter(p => p.key !== measure.key);
      this.pruneOrderBy();
    }
  }

  addMeasure(measure: SummaryMeasureSpec): void {
    if (this.isMeasureAdded(measure.key)) return;
    this.summaryMeasures = [...this.summaryMeasures, this.toPick(measure.key, measure.label, '')];
  }

  removePick(list: 'groupBy' | 'measures', index: number): void {
    if (list === 'groupBy') this.summaryGroupBy = this.summaryGroupBy.filter((_, i) => i !== index);
    else this.summaryMeasures = this.summaryMeasures.filter((_, i) => i !== index);
    this.pruneOrderBy();
  }

  // ----- Order by -----

  /** What a summary can be sorted on: its own group-by fields and totals. */
  get orderOptions(): { key: string; label: string; kind: string }[] {
    const label = (p: SummaryPick) => p.label.trim() || p.defaultLabel;
    return [
      ...this.summaryGroupBy.map(p => ({ key: p.key, label: label(p), kind: 'Group by' })),
      ...this.summaryMeasures.map(p => ({ key: p.key, label: label(p), kind: 'Total' })),
    ];
  }

  /** Options for one sort row: its own key plus those no other row uses. */
  orderOptionsFor(index: number): { key: string; label: string; kind: string }[] {
    const taken = new Set(this.summaryOrderBy.filter((_, i) => i !== index).map(o => o.key));
    return this.orderOptions.filter(o => !taken.has(o.key));
  }

  orderChoices(index: number): PfSelectOption[] {
    return this.orderOptionsFor(index).map(o => ({ id: o.key, itemName: `${o.label} (${o.kind})` }));
  }

  get canAddOrder(): boolean {
    return this.summaryOrderBy.length < MAX_ORDER_BY && this.orderOptionsFor(-1).length > 0;
  }

  addOrder(): void {
    const next = this.orderOptionsFor(-1)[0];
    if (!next || this.summaryOrderBy.length >= MAX_ORDER_BY) return;
    // Totals usually read best largest first; group-by fields A-Z.
    const direction: SummaryOrderDirection = this.summaryMeasures.some(p => p.key === next.key) ? 'desc' : 'asc';
    this.summaryOrderBy = [...this.summaryOrderBy, { key: next.key, direction }];
  }

  setOrderKey(index: number, key: string): void {
    this.summaryOrderBy = this.summaryOrderBy.map((o, i) => (i === index ? { ...o, key } : o));
  }

  setOrderDirection(index: number, direction: string): void {
    const dir: SummaryOrderDirection = direction === 'desc' ? 'desc' : 'asc';
    this.summaryOrderBy = this.summaryOrderBy.map((o, i) => (i === index ? { ...o, direction: dir } : o));
  }

  removeOrder(index: number): void {
    this.summaryOrderBy = this.summaryOrderBy.filter((_, i) => i !== index);
  }

  /** Drops sort keys whose group-by field / total was removed. */
  private pruneOrderBy(): void {
    const keys = new Set(this.orderOptions.map(o => o.key));
    this.summaryOrderBy = this.summaryOrderBy.filter(o => keys.has(o.key));
  }

  movePick(list: 'groupBy' | 'measures', index: number, direction: -1 | 1): void {
    const items = [...(list === 'groupBy' ? this.summaryGroupBy : this.summaryMeasures)];
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    [items[index], items[target]] = [items[target], items[index]];
    if (list === 'groupBy') this.summaryGroupBy = items;
    else this.summaryMeasures = items;
  }

  /** Totals picked that can't add up yet: each needs one of its `currencyBy` fields in the group-by. */
  private get totalsMissingCurrency(): SummaryMeasureSpec[] {
    return this.summaryMeasures
      .map(p => this.summaryCatalog.measures.find(m => m.key === p.key))
      .filter((m): m is SummaryMeasureSpec => !!m && m.currencyBy.length > 0 && !m.currencyBy.some(key => this.isGroupByAdded(key)));
  }

  /** The group-by fields to add (first choice of each blocked total), without repeats. */
  get currencyFixes(): SummaryDimensionSpec[] {
    const keys = [...new Set(this.totalsMissingCurrency.map(m => m.currencyBy[0]))];
    return keys
      .map(key => this.summaryCatalog.dimensions.find(d => d.key === key))
      .filter((d): d is SummaryDimensionSpec => !!d);
  }

  /** Amount totals need a currency field in the group-by (the server enforces the same rule). */
  get needsCurrency(): boolean {
    return this.totalsMissingCurrency.length > 0;
  }

  get currencyWarning(): string {
    const names = this.totalsMissingCurrency.map(m => m.label).join(', ');
    return `${names}: amounts in different currencies can't be added up.`;
  }

  get currencyFixLabel(): string {
    return this.currencyFixes.map(d => d.label).join(' and ');
  }

  /** Adds the missing currency field(s) in one click. */
  addCurrency(): void {
    this.currencyFixes.forEach(dim => this.addGroupBy(dim));
  }

  /** Totals matching the search, grouped (Volume, Captured, Amount ...) in catalog order. */
  get measureGroups(): { name: string; items: SummaryMeasureSpec[] }[] {
    const term = this.measureSearch.trim().toLowerCase();
    const groups = new Map<string, SummaryMeasureSpec[]>();
    for (const m of this.summaryCatalog.measures) {
      if (term && !`${m.label} ${m.group} ${m.description}`.toLowerCase().includes(term)) continue;
      const list = groups.get(m.group) ?? [];
      list.push(m);
      groups.set(m.group, list);
    }
    return [...groups.entries()].map(([name, items]) => ({ name, items }));
  }

  /** How many of a group's totals are ticked, for its heading. */
  selectedInGroup(items: SummaryMeasureSpec[]): number {
    return items.filter(m => this.isMeasureAdded(m.key)).length;
  }

  private toSummaryInput(): ReportSummaryInput {
    const clean = (list: SummaryPick[]) => list.map(p => ({ key: p.key, label: p.label.trim() }));
    this.pruneOrderBy();
    return {
      groupBy: clean(this.summaryGroupBy),
      measures: clean(this.summaryMeasures),
      orderBy: this.summaryOrderBy.map(o => ({ key: o.key, direction: o.direction })),
    };
  }

  closeEditor(): void {
    this.isModalOpen = false;
    this.editingId = null;
    this.editingDefault = false;
  }

  /** Catalog fields matching the search, grouped for the picker. */
  get fieldGroups(): FieldGroup[] {
    const term = this.fieldSearch.trim().toLowerCase();
    const groups = new Map<string, ReportFieldSpec[]>();
    for (const field of this.catalog) {
      if (term && !`${field.label} ${field.key} ${field.group}`.toLowerCase().includes(term)) continue;
      const list = groups.get(field.group) ?? [];
      list.push(field);
      groups.set(field.group, list);
    }
    return [...groups.entries()].map(([name, fields]) => ({ name, fields }));
  }

  isAdded(key: string): boolean {
    return this.columns.controls.some(col => col.get('key')?.value === key);
  }

  addColumn(field: ReportFieldSpec): void {
    if (this.isAdded(field.key)) return;
    this.columns.push(
      this.buildColumnGroup({
        key: field.key,
        defaultLabel: field.label,
        defaultWidth: field.width,
        group: field.group,
        masked: !!field.mask,
        label: '',
        width: null,
      }),
    );
  }

  addGroup(group: FieldGroup): void {
    group.fields.forEach(field => this.addColumn(field));
  }

  /**
   * Whether a picker group is collapsed. While searching we always expand so
   * matches stay visible regardless of the user's manual collapse state.
   */
  isGroupCollapsed(name: string): boolean {
    if (this.fieldSearch.trim()) return false;
    return this.collapsedGroups.has(name);
  }

  toggleGroup(name: string): void {
    if (this.collapsedGroups.has(name)) {
      this.collapsedGroups.delete(name);
    } else {
      this.collapsedGroups.add(name);
    }
  }

  /** How many of a group's fields are already added, for the collapsed summary. */
  groupAddedCount(group: FieldGroup): number {
    return group.fields.filter(field => this.isAdded(field.key)).length;
  }

  removeColumn(index: number): void {
    this.columns.removeAt(index);
  }

  moveColumn(index: number, direction: -1 | 1): void {
    const target = index + direction;
    if (target < 0 || target >= this.columns.length) return;
    const control = this.columns.at(index);
    this.columns.removeAt(index);
    this.columns.insert(target, control);
  }

  /** The move and remove buttons are the same in every list of the editor. */
  move(list: 'groupBy' | 'measures' | 'columns', index: number, direction: -1 | 1): void {
    if (list === 'columns') this.moveColumn(index, direction);
    else this.movePick(list, index, direction);
  }

  remove(list: 'groupBy' | 'measures' | 'columns', index: number): void {
    if (list === 'columns') this.removeColumn(index);
    else this.removePick(list, index);
  }

  clearColumns(): void {
    this.columns.clear();
  }

  private toInput(): ReportTemplateInput {
    // getRawValue: the Default template's disabled "Active" switch must still be sent (as active).
    const value = this.form.getRawValue();
    return {
      name: (value.name ?? '').trim(),
      description: (value.description ?? '').trim(),
      kind: value.kind,
      section: value.kind === 'section' ? value.section : '',
      status: value.active ? 'active' : 'inactive',
      sort_order: Number(value.sort_order) || 0,
      summary: value.kind === 'summary' ? this.toSummaryInput() : undefined,
      columns: value.kind !== 'columns' ? [] : this.columns.controls.map(col => {
        const width = col.get('width')?.value;
        return {
          key: col.get('key')?.value,
          label: (col.get('label')?.value ?? '').trim(),
          width: width === null || width === '' ? null : Number(width),
        };
      }),
    };
  }

  /** The first reason the form is invalid, in field order. */
  private formProblem(): string {
    const name = this.form.get('name')?.errors;
    if (name?.['required']) return 'Template name is required.';
    if (name?.['maxlength']) return 'Template name can be at most 60 characters.';
    if (this.form.get('description')?.errors?.['maxlength']) return 'Description can be at most 300 characters.';
    if (this.columns.invalid) return 'Some column widths must be between 60 and 600.';
    return 'Please check the highlighted fields.';
  }

  private summaryProblem(): string {
    if (this.summaryGroupBy.length === 0) return 'Choose at least one field to group by.';
    if (this.summaryMeasures.length === 0) return 'Choose at least one total to show.';
    if (this.needsCurrency) return `Add ${this.currencyFixes.map(d => d.label).join(' and ')} to the group-by fields. ${this.currencyWarning}`;
    return '';
  }

  save(): void {
    if (this.isSaving) return;
    if (this.isSection && !this.form.get('section')?.value) {
      this.notify('error', 'Choose the report section this template shows.');
      return;
    }
    if (this.isSummary) {
      const problem = this.summaryProblem();
      if (problem) {
        this.notify('error', problem);
        return;
      }
    } else if (!this.isSection && this.columns.length === 0) {
      this.notify('error', 'Add at least one column.');
      return;
    }
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      this.notify('error', this.formProblem());
      return;
    }

    this.isSaving = true;
    const input = this.toInput();
    const request$ = this.editingId
      ? this.templateService.update(this.editingId, input)
      : this.templateService.create(this.reportType, input);

    request$.pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        const wasEdit = !!this.editingId;
        this.isSaving = false;
        this.closeEditor();
        // The save response resolves from window.crypto.subtle (response decryption),
        // whose continuation can land outside the Angular zone. Force a change-detection
        // pass so the modal closes and the toast shows now, not on the next user action.
        this.cdr.detectChanges();
        this.loadTemplates();
        this.notify('success', wasEdit ? 'Template updated' : 'Template created');
      },
      error: err => {
        this.isSaving = false;
        this.cdr.detectChanges();
        this.notify('error', err?.message || 'Failed to save the template');
      },
    });
  }

  // ── Delete ────────────────────────────────────────────────────────────────

  get deleteConfig(): ConfirmationConfig {
    return {
      title: 'Delete template', message: `Are you sure you want to delete "${this.deleteTarget?.name ?? ''}"? It will no longer appear in the ${this.reportName}.`,
      confirmText: 'Delete', cancelText: 'Cancel', type: 'warning',
    };
  }

  cancelDelete(): void {
    this.deleteTarget = null;
  }

  confirmDelete(): void {
    const target = this.deleteTarget;
    if (!target) return;
    this.isDeleting = true;
    this.templateService.remove(target._id).pipe(takeUntil(this.destroy$)).subscribe({
      next: () => {
        this.isDeleting = false;
        this.deleteTarget = null;
        this.cdr.detectChanges();
        this.loadTemplates();
        this.notify('success', 'Template deleted');
      },
      error: err => {
        this.isDeleting = false;
        this.cdr.detectChanges();
        this.notify('error', err?.message || 'Failed to delete the template');
      },
    });
  }

  // ── Toast ─────────────────────────────────────────────────────────────────

  onToastClosed(): void {
    this.showToast = false;
    this.cdr.detectChanges();
  }

  private notify(type: ToastType, message: string): void {
    // Re-create the toast so a second message shown right after the first still animates in.
    this.showToast = false;
    setTimeout(() => {
      this.toastMessage = message;
      this.toastType = type;
      this.showToast = true;
      this.cdr.detectChanges();
    }, 10);
  }
}
