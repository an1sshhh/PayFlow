import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditStatusCodesComponent } from './edit-status-codes.component';

describe('EditAcquirerComponent', () => {
  let component: EditStatusCodesComponent;
  let fixture: ComponentFixture<EditStatusCodesComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditStatusCodesComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditStatusCodesComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
