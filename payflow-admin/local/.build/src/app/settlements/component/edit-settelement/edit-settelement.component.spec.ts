import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditSettelementComponent } from './edit-settelement.component';

describe('EditSettelementComponent', () => {
  let component: EditSettelementComponent;
  let fixture: ComponentFixture<EditSettelementComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditSettelementComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditSettelementComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
