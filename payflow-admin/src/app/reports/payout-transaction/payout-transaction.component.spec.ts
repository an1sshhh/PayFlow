import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PayoutTransactionComponent } from './payout-transaction.component';

describe('PayoutTransactionComponent', () => {
  let component: PayoutTransactionComponent;
  let fixture: ComponentFixture<PayoutTransactionComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayoutTransactionComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PayoutTransactionComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
