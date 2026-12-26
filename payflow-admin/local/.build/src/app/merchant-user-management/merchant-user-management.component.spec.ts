import { ComponentFixture, TestBed } from '@angular/core/testing';

import { MerchantUserManagementComponent } from './merchant-user-management.component';

describe('MerchantUserManagementComponent', () => {
  let component: MerchantUserManagementComponent;
  let fixture: ComponentFixture<MerchantUserManagementComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MerchantUserManagementComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(MerchantUserManagementComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
