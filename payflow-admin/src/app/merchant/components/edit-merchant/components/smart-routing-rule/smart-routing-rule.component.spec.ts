import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { By } from '@angular/platform-browser';
import { Observable, of } from 'rxjs';

import { SmartRoutingRuleComponent } from './smart-routing-rule.component';
import { EditSmartRoutingRuleComponent } from './components/edit-smart-routing-rule/edit-smart-routing-rule.component';
import { ApiService } from '../../../../../shared/services/api.service';

describe('SmartRoutingRuleComponent', () => {
  let component: SmartRoutingRuleComponent;
  let fixture: ComponentFixture<SmartRoutingRuleComponent>;

  const openEditor = (): EditSmartRoutingRuleComponent | undefined =>
    fixture.debugElement.query(By.directive(EditSmartRoutingRuleComponent))?.componentInstance;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SmartRoutingRuleComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SmartRoutingRuleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('opens Add New with an empty form after a cancelled Add', () => {
    component.addRule();
    fixture.detectChanges();
    const first = openEditor()!;
    first.rule.name = 'Half-filled rule';
    first.onRulesUpdated({ condition: 'and', rules: [{ field: 'tid', operator: '=', value: 'T1' }] });

    component.onCloseModal();
    fixture.detectChanges();
    expect(openEditor()).toBeUndefined();

    component.addRule();
    fixture.detectChanges();
    const second = openEditor()!;
    expect(second).not.toBe(first);
    expect(second.rule.name).toBe('');
    expect(second.query.rules).toEqual([]);
  });

  it('does not change the table row when an Edit is cancelled', () => {
    const query = { condition: 'and', rules: [{ field: 'tid', operator: '=', value: 'T1' }] };
    const row = { id: 'm1', name: 'Rule A', status: 'Active', index: 0, rules: { name: 'Rule A', query, acquirer: 'a1' } };
    component.originalResponse = { rules: [row.rules] };
    component.onEditRule({ row, action: '', option: { label: 'Edit' } });
    fixture.detectChanges();

    const editor = openEditor()!;
    editor.query.rules.push({ field: 'tid', operator: '=', value: 'T2' });
    component.onCloseModal();
    fixture.detectChanges();

    expect(query.rules.length).toBe(1);
  });
});

describe('SmartRoutingRuleComponent with saved rules', () => {
  let component: SmartRoutingRuleComponent;
  let posts: { url: string; body: any }[];
  const rule = (name: string, status: unknown) => ({
    name,
    status,
    acquirer: 'a1',
    createdon: '2026-09-30T00:00:00.000Z',
    query: { condition: 'and', rules: [{ field: 'tid', operator: '=', value: name }] }
  });
  let merchant: { _id: string; rules: ReturnType<typeof rule>[] };

  beforeEach(async () => {
    posts = [];
    merchant = {
      _id: 'm1',
      rules: [rule('A', true), rule('B', 'true'), rule('C', 'false'), rule('D', { id: true, itemName: 'Active' }), rule('E', false)]
    };
    const api = {
      post: (url: string, body: any): Observable<any> => {
        posts.push({ url, body });
        if (url === '/base/filter') return of({ status: true, data: { items: [merchant] } });
        return of({ status: true, data: { items: [] } });
      },
      get: (): Observable<any> => of({ status: true, data: [] })
    };

    await TestBed.configureTestingModule({
      imports: [SmartRoutingRuleComponent],
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting(), { provide: ApiService, useValue: api }]
    }).compileComponents();

    const fixture = TestBed.createComponent(SmartRoutingRuleComponent);
    fixture.componentRef.setInput('merchantId', 'm1');
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  // VP-3515: a stored "false" is Suspended, never Active.
  it('labels every saved spelling of the status correctly', () => {
    expect(component.tableData.map(row => [row['name'], row['status']])).toEqual([
      ['A', 'Active'], ['B', 'Active'], ['C', 'Suspended'], ['D', 'Active'], ['E', 'Suspended']
    ]);
  });

  it('sends the list without the deleted rule, leaving the loaded list as it is', () => {
    const row = component.tableData[2];
    component.deleteRule(row);
    const create = posts.find(p => p.url === '/base/create')!;
    expect(create.body.data.rules.map((r: { name: string }) => r.name)).toEqual(['A', 'B', 'D', 'E']);
    expect(row['response'].rules.length).toBe(5);
  });
});
