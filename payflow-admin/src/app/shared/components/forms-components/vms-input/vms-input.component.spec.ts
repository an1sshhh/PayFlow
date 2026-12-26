import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsInputComponent } from './vms-input.component';

describe('VmsInputComponent', () => {
  let component: VmsInputComponent;
  let fixture: ComponentFixture<VmsInputComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsInputComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsInputComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
