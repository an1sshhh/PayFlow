import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ViewMerchantLedgerComponent } from './view-merchant-ledger.component';

describe('ViewMerchantLedgerComponent', () => {
  let component: ViewMerchantLedgerComponent;
  let fixture: ComponentFixture<ViewMerchantLedgerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViewMerchantLedgerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ViewMerchantLedgerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
