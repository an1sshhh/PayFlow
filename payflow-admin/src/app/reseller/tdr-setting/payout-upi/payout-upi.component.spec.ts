import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PayoutUpiComponent } from './payout-upi.component';

describe('PayoutUpiComponent', () => {
  let component: PayoutUpiComponent;
  let fixture: ComponentFixture<PayoutUpiComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayoutUpiComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PayoutUpiComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
