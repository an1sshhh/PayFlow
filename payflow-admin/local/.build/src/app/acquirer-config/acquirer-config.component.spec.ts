import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AcquirerConfigComponent } from './acquirer-config.component';

describe('AcquirerConfigComponent', () => {
  let component: AcquirerConfigComponent;
  let fixture: ComponentFixture<AcquirerConfigComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AcquirerConfigComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(AcquirerConfigComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
