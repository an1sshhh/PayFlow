import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VelocityMonitoringComponent } from './velocity-monitoring.component';

describe('VelocityMonitoringComponent', () => {
  let component: VelocityMonitoringComponent;
  let fixture: ComponentFixture<VelocityMonitoringComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VelocityMonitoringComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VelocityMonitoringComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
