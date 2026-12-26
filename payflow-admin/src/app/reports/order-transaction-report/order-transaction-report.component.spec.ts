import { ComponentFixture, TestBed } from '@angular/core/testing';

import { OrderTransactionReportComponent } from './order-transaction-report.component';

describe('OrderTransactionReportComponent', () => {
  let component: OrderTransactionReportComponent;
  let fixture: ComponentFixture<OrderTransactionReportComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [OrderTransactionReportComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(OrderTransactionReportComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
