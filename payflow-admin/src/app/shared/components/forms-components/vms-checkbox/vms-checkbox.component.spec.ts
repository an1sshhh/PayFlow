import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsCheckboxComponent } from './vms-checkbox.component';

describe('VmsCheckboxComponent', () => {
  let component: VmsCheckboxComponent;
  let fixture: ComponentFixture<VmsCheckboxComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsCheckboxComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsCheckboxComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
