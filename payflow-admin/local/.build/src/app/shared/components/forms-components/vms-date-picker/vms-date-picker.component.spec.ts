import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsDatePickerComponent } from './vms-date-picker.component';

describe('VmsDatePickerComponent', () => {
  let component: VmsDatePickerComponent;
  let fixture: ComponentFixture<VmsDatePickerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsDatePickerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsDatePickerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
