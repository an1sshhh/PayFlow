import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditCardTokenComponent } from './edit-card-token.component';

describe('EditCardTokenComponent', () => {
  let component: EditCardTokenComponent;
  let fixture: ComponentFixture<EditCardTokenComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditCardTokenComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditCardTokenComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
