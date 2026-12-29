import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { ReportConfigComponent } from './report-config.component';
import { ReportFieldSpec, ReportTemplate, ReportTemplateColumn, ReportTemplateService } from '../services/report-template.service';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';

const field = (key: string, label: string): ReportFieldSpec => ({ key, label, group: 'Transaction', sources: [key], type: 'text', mask: null, fallback: '-', dashZero: false, width: 140 });
const column = (key: string, label: string): ReportTemplateColumn => ({ key, label, width: 140, customLabel: '', customWidth: null, field: field(key, label) });

const template = (over: Partial<ReportTemplate>): ReportTemplate => ({
  _id: 'id', reportType: 'payment-transactions', code: 'c', name: 'N', description: '', kind: 'columns', section: '', isDefault: false,
  status: 'active', sort_order: 0, columns: [], ...over,
} as ReportTemplate);

const TEMPLATES: ReportTemplate[] = [
  template({ _id: 's1', code: 'key-insights', name: 'Key insights', kind: 'section', section: 'insights' }),
  template({ _id: 's2', code: 'currency-summary', name: 'Currency summary', kind: 'section', section: 'currency', status: 'inactive' }),
  template({ _id: 'c0', code: 'default', name: 'Default', isDefault: true, columns: [column('trans_id', 'Transaction ID'), column('amount', 'Amount')] }),
  template({ _id: 'c1', code: 'finance-view', name: 'Finance View', columns: [column('amount', 'Amount')] }),
];

describe('ReportConfigComponent', () => {
  const setup = async (access: string[] = ['View', 'Edit']) => {
    await TestBed.configureTestingModule({
      imports: [ReportConfigComponent],
      providers: [
        { provide: ReportTemplateService, useValue: {
          list: () => of(TEMPLATES),
          catalog: () => of({ fields: [field('trans_id', 'Transaction ID')], sections: [{ id: 'insights', label: 'Key insights', group: 'Overview', description: 'd' }, { id: 'currency', label: 'Currency summary', group: 'Currencies', description: 'd' }] }),
        } },
        { provide: SimpleAccessService, useValue: { getData: () => of({ access }) } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(ReportConfigComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, comp: fixture.componentInstance, el: fixture.nativeElement as HTMLElement };
  };

  it('splits the templates into Report sections and Column sets, with counts in the tab labels', async () => {
    const { comp } = await setup();
    expect(comp.tabsList.map(t => t.label)).toEqual(['Report sections (2)', 'Column sets (2)', 'Summaries (0)']);
    expect(comp.sectionRows.map(r => r['name'])).toEqual(['Key insights', 'Currency summary']);
    expect(comp.columnRows.map(r => r['name'])).toEqual(['Default (default)', 'Finance View']);
    expect(comp.columnRows.map(r => r['contents'])).toEqual(['2', '1']);
  });

  it('opens on Report sections and shows the Column sets table after switching tabs', async () => {
    const { fixture, el } = await setup();
    expect(el.textContent).toContain('Each report section is one block');
    expect(el.textContent).not.toContain('Finance View');

    const tabs = el.querySelectorAll<HTMLElement>('[role=tab]');
    tabs[1].click();
    fixture.detectChanges();
    expect(el.textContent).toContain('Finance View');
    expect(el.textContent).toContain('Default (default)');
    expect(el.textContent).not.toContain('Each report section is one block');
  });

  it('only offers Add on the Column sets tab, since report sections are pre-seeded', async () => {
    const { fixture, comp, el } = await setup();
    // Report sections tab: no Add button at all.
    expect(el.querySelector('.pf-page-header pf-button')).toBeNull();

    el.querySelectorAll<HTMLElement>('[role=tab]')[1].click();
    fixture.detectChanges();
    // Column sets tab: Add appears and creates a column set.
    expect(comp.addLabel).toBe('Add column set');
    expect(el.querySelector('.pf-page-header pf-button')).not.toBeNull();
    comp.openCreate();
    expect(comp.isSection).toBe(false);
    expect(el.textContent).not.toContain('Template type');
  });

  it('refuses to delete the Default but lets any other template be deleted', async () => {
    const { comp } = await setup();
    comp.onActionClicked({ option: { label: 'Delete' }, row: { id: 'c0' } as never });
    expect(comp.deleteTarget).toBeNull();
    comp.onActionClicked({ option: { label: 'Delete' }, row: { id: 'c1' } as never });
    expect(comp.deleteTarget?.name).toBe('Finance View');
  });

  it('hides Add on the Column sets tab for people without Edit access', async () => {
    const { fixture, el } = await setup(['View']);
    el.querySelectorAll<HTMLElement>('[role=tab]')[1].click();
    fixture.detectChanges();
    expect(el.querySelector('.pf-page-header pf-button')).toBeNull();
  });
});
