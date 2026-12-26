import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsStepWizardComponent } from './vms-step-wizard.component';

describe('StepWizardComponent', () => {
  let component: VmsStepWizardComponent;
  let fixture: ComponentFixture<VmsStepWizardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsStepWizardComponent]
    })
      .compileComponents();

    fixture = TestBed.createComponent(VmsStepWizardComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
