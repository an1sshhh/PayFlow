import { ComponentFixture, TestBed } from '@angular/core/testing';

import { SchedulerConfigComponent } from './scheduler-config.component';

describe('SchedulerConfigComponent', () => {
  let component: SchedulerConfigComponent;
  let fixture: ComponentFixture<SchedulerConfigComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SchedulerConfigComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SchedulerConfigComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
