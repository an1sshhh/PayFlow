import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PayinDebitCardComponent } from './payin-debit-card.component';

describe('PayinDebitCardComponent', () => {
  let component: PayinDebitCardComponent;
  let fixture: ComponentFixture<PayinDebitCardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayinDebitCardComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PayinDebitCardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
