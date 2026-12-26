import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PayinWalletComponent } from './payin-wallet.component';

describe('PayinWalletComponent', () => {
  let component: PayinWalletComponent;
  let fixture: ComponentFixture<PayinWalletComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayinWalletComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PayinWalletComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
