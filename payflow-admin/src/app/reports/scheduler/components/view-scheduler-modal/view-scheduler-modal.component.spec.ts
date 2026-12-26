import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ViewSchedulerModalComponent } from './view-scheduler-modal.component';

describe('ViewSchedulerModalComponent', () => {
  let component: ViewSchedulerModalComponent;
  let fixture: ComponentFixture<ViewSchedulerModalComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViewSchedulerModalComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ViewSchedulerModalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
