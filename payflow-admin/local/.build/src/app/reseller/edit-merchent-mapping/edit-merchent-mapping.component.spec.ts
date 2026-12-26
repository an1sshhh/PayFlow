import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditMerchentMappingComponent } from './edit-merchent-mapping.component';

describe('EditMerchentMappingComponent', () => {
  let component: EditMerchentMappingComponent;
  let fixture: ComponentFixture<EditMerchentMappingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditMerchentMappingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditMerchentMappingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
