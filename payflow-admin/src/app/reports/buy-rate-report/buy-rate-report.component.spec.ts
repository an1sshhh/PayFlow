import { ComponentFixture, TestBed } from '@angular/core/testing';

import { BuyRateReportComponent } from './buy-rate-report.component';

describe('BuyRateReportComponent', () => {
  let component: BuyRateReportComponent;
  let fixture: ComponentFixture<BuyRateReportComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BuyRateReportComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(BuyRateReportComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
