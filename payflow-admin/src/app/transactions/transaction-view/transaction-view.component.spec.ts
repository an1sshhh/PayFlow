import { ComponentFixture, TestBed } from '@angular/core/testing';

import { TransactionViewComponent } from './transaction-view.component';

describe('TransactionViewComponent', () => {
  let component: TransactionViewComponent;
  let fixture: ComponentFixture<TransactionViewComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TransactionViewComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(TransactionViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows refund times as stored, like order times', () => {
    const view = component as unknown as { transformRefundData(items: Record<string, unknown>[]): Record<string, unknown>[] };
    const rows = view.transformRefundData([{ _id: 'r1', createdAt: '2026-12-26T18:21:09.000Z' }, { _id: 'r2' }]);
    expect(rows.map((row) => row['createdAt'])).toEqual(['26 Dec 2026, 18:21:09', 'N/A']);
  });

  it('shows timeline times as stored, like order times', () => {
    const view = component as unknown as { formatItemsWithDate(items: Record<string, unknown>[]): Record<string, unknown>[] };
    const steps = view.formatItemsWithDate([{ title: 'Payment started', createdAt: '2026-12-26T18:21:09.000Z' }, { title: 'No time' }]);
    expect(steps.map((step) => step['createdAt'])).toEqual(['26 Dec 2026, 18:21:09', 'N/A']);
  });
});
