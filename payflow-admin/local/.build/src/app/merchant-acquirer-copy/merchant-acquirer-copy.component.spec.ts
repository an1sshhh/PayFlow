import { ComponentFixture, TestBed } from '@angular/core/testing';

import { MerchantAcquirerCopyComponent } from './merchant-acquirer-copy.component';

describe('MerchantAcquirerCopyComponent', () => {
  let component: MerchantAcquirerCopyComponent;
  let fixture: ComponentFixture<MerchantAcquirerCopyComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MerchantAcquirerCopyComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(MerchantAcquirerCopyComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
