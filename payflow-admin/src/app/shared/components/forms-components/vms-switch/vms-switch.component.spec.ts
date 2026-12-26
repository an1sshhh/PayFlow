import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsSwitchComponent } from './vms-switch.component';

describe('VmsSwitchComponent', () => {
  let component: VmsSwitchComponent;
  let fixture: ComponentFixture<VmsSwitchComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsSwitchComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsSwitchComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
