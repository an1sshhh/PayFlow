import { ComponentFixture, TestBed } from '@angular/core/testing';

import { MerchantCardTokenComponent } from './merchant-card-token.component';

describe('MerchantCardTokenComponent', () => {
  let component: MerchantCardTokenComponent;
  let fixture: ComponentFixture<MerchantCardTokenComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MerchantCardTokenComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(MerchantCardTokenComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
