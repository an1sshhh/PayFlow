import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FunnelReportScheduleComponent } from './funnel-report-schedule.component';

describe('FunnelReportScheduleComponent', () => {
  let component: FunnelReportScheduleComponent;
  let fixture: ComponentFixture<FunnelReportScheduleComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FunnelReportScheduleComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(FunnelReportScheduleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
