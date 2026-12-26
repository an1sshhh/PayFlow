import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ProfitAndLossSummaryComponent } from './profit-and-loss-summary.component';

describe('ProfitAndLossSummaryComponent', () => {
  let component: ProfitAndLossSummaryComponent;
  let fixture: ComponentFixture<ProfitAndLossSummaryComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ProfitAndLossSummaryComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ProfitAndLossSummaryComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
