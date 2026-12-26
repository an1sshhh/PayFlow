import { ComponentFixture, TestBed } from '@angular/core/testing';

import { MerchantOnboardingWorkflowComponent } from './merchant-onboarding-workflow.component';

describe('MerchantOnboardingWorkflowComponent', () => {
  let component: MerchantOnboardingWorkflowComponent;
  let fixture: ComponentFixture<MerchantOnboardingWorkflowComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MerchantOnboardingWorkflowComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(MerchantOnboardingWorkflowComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
