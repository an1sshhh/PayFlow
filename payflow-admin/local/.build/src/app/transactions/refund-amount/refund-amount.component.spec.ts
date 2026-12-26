import { ComponentFixture, TestBed } from '@angular/core/testing';

import { RefundAmountComponent } from './refund-amount.component';

describe('RefundAmountComponent', () => {
  let component: RefundAmountComponent;
  let fixture: ComponentFixture<RefundAmountComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RefundAmountComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(RefundAmountComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
