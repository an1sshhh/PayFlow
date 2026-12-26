import { ComponentFixture, TestBed } from '@angular/core/testing';

import { KycConfigurationComponent } from './kyc-configuration.component';

describe('KycConfigurationComponent', () => {
  let component: KycConfigurationComponent;
  let fixture: ComponentFixture<KycConfigurationComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [KycConfigurationComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(KycConfigurationComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
