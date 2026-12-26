import { ComponentFixture, TestBed } from '@angular/core/testing';

import { SalesRateReportComponent } from './sales-rate-report.component';

describe('SalesRateReportComponent', () => {
  let component: SalesRateReportComponent;
  let fixture: ComponentFixture<SalesRateReportComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SalesRateReportComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SalesRateReportComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
