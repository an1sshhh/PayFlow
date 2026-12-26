import { ComponentFixture, TestBed } from '@angular/core/testing';

import { PayinNetBankingComponent } from './payin-net-banking.component';

describe('PayinNetBankingComponent', () => {
  let component: PayinNetBankingComponent;
  let fixture: ComponentFixture<PayinNetBankingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PayinNetBankingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(PayinNetBankingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
