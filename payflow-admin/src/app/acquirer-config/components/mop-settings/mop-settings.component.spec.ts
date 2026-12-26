import { ComponentFixture, TestBed } from '@angular/core/testing';

import { MopSettingsComponent } from './mop-settings.component';

describe('MopSettingsComponent', () => {
  let component: MopSettingsComponent;
  let fixture: ComponentFixture<MopSettingsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [MopSettingsComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(MopSettingsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
