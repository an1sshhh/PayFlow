import { ComponentFixture, TestBed } from '@angular/core/testing';

import { BasicMerchantComponent } from './basic-merchant.component';

describe('BasicMerchantComponent', () => {
  let component: BasicMerchantComponent;
  let fixture: ComponentFixture<BasicMerchantComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BasicMerchantComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(BasicMerchantComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
