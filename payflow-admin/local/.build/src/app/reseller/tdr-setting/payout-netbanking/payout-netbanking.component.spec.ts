import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PayoutNetbankingComponent } from './payout-netbanking.component';

describe('PayoutNetbankingComponent', () => {
  let component: PayoutNetbankingComponent;
  let fixture: ComponentFixture<PayoutNetbankingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayoutNetbankingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PayoutNetbankingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
