import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AcquirerMerchantComponent } from './acquirer-merchant.component';

describe('AcquirerMerchantComponent', () => {
  let component: AcquirerMerchantComponent;
  let fixture: ComponentFixture<AcquirerMerchantComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AcquirerMerchantComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(AcquirerMerchantComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
