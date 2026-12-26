import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsRadioGroupComponent } from './vms-radio-group.component';

describe('VmsRadioGroupComponent', () => {
  let component: VmsRadioGroupComponent;
  let fixture: ComponentFixture<VmsRadioGroupComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      declarations: [VmsRadioGroupComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsRadioGroupComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
