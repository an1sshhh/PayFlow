import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PayinUpiComponent } from './payin-upi.component';

describe('PayinUpiComponent', () => {
  let component: PayinUpiComponent;
  let fixture: ComponentFixture<PayinUpiComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayinUpiComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PayinUpiComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
