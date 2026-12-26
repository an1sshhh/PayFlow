import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsCheckboxGroupComponent } from './vms-checkbox-group.component';

describe('VmsCheckboxGroupComponent', () => {
  let component: VmsCheckboxGroupComponent;
  let fixture: ComponentFixture<VmsCheckboxGroupComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [VmsCheckboxGroupComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsCheckboxGroupComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
