import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FunnelReportComponent } from './funnel-report.component';

describe('FunnelReportComponent', () => {
  let component: FunnelReportComponent;
  let fixture: ComponentFixture<FunnelReportComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FunnelReportComponent]
    }).compileComponents();

    fixture = TestBed.createComponent(FunnelReportComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
