import { ComponentFixture, TestBed } from '@angular/core/testing';

import { EditWhitelabelComponent } from './edit-whitelabel.component';

describe('EditAcquirerComponent', () => {
  let component: EditWhitelabelComponent;
  let fixture: ComponentFixture<EditWhitelabelComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [EditWhitelabelComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(EditWhitelabelComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
