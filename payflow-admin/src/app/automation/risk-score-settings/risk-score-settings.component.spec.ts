import { ComponentFixture, TestBed } from '@angular/core/testing';

import { RiskScoreSettingsComponent } from './risk-score-settings.component';

describe('RiskScoreSettingsComponent', () => {
  let component: RiskScoreSettingsComponent;
  let fixture: ComponentFixture<RiskScoreSettingsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RiskScoreSettingsComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(RiskScoreSettingsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
