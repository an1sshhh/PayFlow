import { ComponentFixture, TestBed } from '@angular/core/testing';

import { MerchantLedgerComponent } from './merchant-ledger.component';

describe('MerchantLedgerComponent', () => {
  let component: MerchantLedgerComponent;
  let fixture: ComponentFixture<MerchantLedgerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MerchantLedgerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(MerchantLedgerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
