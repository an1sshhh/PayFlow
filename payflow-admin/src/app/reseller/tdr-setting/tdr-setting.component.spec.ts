import { ComponentFixture, TestBed } from '@angular/core/testing';

import { TdrSettingComponent } from './tdr-setting.component';

describe('TdrSettingComponent', () => {
  let component: TdrSettingComponent;
  let fixture: ComponentFixture<TdrSettingComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TdrSettingComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(TdrSettingComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
