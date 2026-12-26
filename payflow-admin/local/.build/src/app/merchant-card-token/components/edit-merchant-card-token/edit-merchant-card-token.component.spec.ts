import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditMerchantCardTokenComponent } from './edit-merchant-card-token.component';

describe('EditMerchantCardTokenComponent', () => {
  let component: EditMerchantCardTokenComponent;
  let fixture: ComponentFixture<EditMerchantCardTokenComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditMerchantCardTokenComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditMerchantCardTokenComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
