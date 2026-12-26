import { ComponentFixture, TestBed } from '@angular/core/testing';

import { MerchantMappingComponent } from './merchant-mapping.component';

describe('MerchantMappingComponent', () => {
  let component: MerchantMappingComponent;
  let fixture: ComponentFixture<MerchantMappingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MerchantMappingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(MerchantMappingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
