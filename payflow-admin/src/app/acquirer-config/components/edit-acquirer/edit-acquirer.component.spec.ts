import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditAcquirerComponent } from './edit-acquirer.component';

describe('EditAcquirerComponent', () => {
  let component: EditAcquirerComponent;
  let fixture: ComponentFixture<EditAcquirerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditAcquirerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditAcquirerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
