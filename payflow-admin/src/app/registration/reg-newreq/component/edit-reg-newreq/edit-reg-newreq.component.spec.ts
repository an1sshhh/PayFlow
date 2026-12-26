import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditRegNewreqComponent } from './edit-reg-newreq.component';

describe('EditRegNewreqComponent', () => {
  let component: EditRegNewreqComponent;
  let fixture: ComponentFixture<EditRegNewreqComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditRegNewreqComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditRegNewreqComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
