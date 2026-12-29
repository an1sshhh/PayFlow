import { ComponentFixture, TestBed } from '@angular/core/testing';

import { of } from 'rxjs';
import { vi } from 'vitest';
import { ActivityLogService } from '../../shared/services/activity-log.service';
import { ApiService } from '../../shared/services/api.service';
import { SimpleAccessService } from '../../shared/services/simpleaccess.service';
import { SubscriptionComponent } from './subscription.component';

describe('SubscriptionComponent', () => {
  let component: SubscriptionComponent;
  let fixture: ComponentFixture<SubscriptionComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SubscriptionComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SubscriptionComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

describe('SubscriptionComponent filters', () => {
  const setup = async () => {
    const post = vi.fn((url: string) => of(url.endsWith('/subscriptionReports') ? { data: { _id: 'r1', filter: '', fileName: '', status: 'COMPLETED', createdAt: '' } } : { items: [], total: 0 }));
    await TestBed.configureTestingModule({
      imports: [SubscriptionComponent],
      providers: [
        { provide: ApiService, useValue: { post } },
        { provide: SimpleAccessService, useValue: { getData: () => of(null) } },
        { provide: ActivityLogService, useValue: { logExport: vi.fn() } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(SubscriptionComponent);
    fixture.detectChanges();
    const searches = () => (post.mock.calls as unknown[][]).filter(([url]) => String(url).endsWith('/subscriptionReports')).map(([, body]) => body);
    return { fixture, comp: fixture.componentInstance, searches };
  };

  it('searches with the type, status and token only when Search is pressed', async () => {
    const { fixture, comp, searches } = await setup();
    comp.onTypePicked({ id: 'Plans', itemName: 'Plans' });
    comp.onStatusPicked({ id: 'Created', itemName: 'Created' });
    comp.onOrderTokenChange('TOK1');
    expect(searches()).toEqual([]);
    comp.generateReport();
    expect(searches()).toEqual([{ from_date: '', to_date: '', order_token: 'TOK1', type: 'Plans', sub_type: 'Create Plan payflow' }]);
    fixture.destroy();
  });

  it('applying dates searches at once, and Reset clears them and searches again', async () => {
    const { fixture, comp, searches } = await setup();
    comp.onFiltersChange({ date: { start: '01/12/2026', end: '26/12/2026' } });
    expect(comp.dateText).toBe('01/12/2026 – 26/12/2026');
    comp.onReset();
    expect(comp.dateText).toBe('');
    expect(searches()).toEqual([
      { from_date: '2026-12-01', to_date: '2026-12-26', order_token: '', type: '', sub_type: '' },
      { from_date: '', to_date: '', order_token: '', type: '', sub_type: '' },
    ]);
    fixture.destroy();
  });

  it('a new type clears the status and offers its own', async () => {
    const { fixture, comp } = await setup();
    comp.onTypePicked({ id: 'Plans', itemName: 'Plans' });
    comp.onStatusPicked({ id: 'Created', itemName: 'Created' });
    comp.onTypePicked({ id: 'AddOns', itemName: 'AddOns' });
    expect(comp.statusCode).toBe('');
    expect(comp.statusField.data.map(option => option.id)).toEqual(['Created', 'Fetched', 'Deleted']);
    fixture.destroy();
  });
});
