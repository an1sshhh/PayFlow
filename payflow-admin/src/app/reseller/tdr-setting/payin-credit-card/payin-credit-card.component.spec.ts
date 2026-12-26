import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PayinCreditCardComponent } from './payin-credit-card.component';

describe('PayinCreditCardComponent', () => {
  let component: PayinCreditCardComponent;
  let fixture: ComponentFixture<PayinCreditCardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayinCreditCardComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PayinCreditCardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
