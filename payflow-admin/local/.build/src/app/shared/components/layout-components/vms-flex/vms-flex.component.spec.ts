import { ComponentFixture, TestBed } from '@angular/core/testing';

import { VmsFlexComponent } from './vms-flex.component';

describe('VmsFlexComponent', () => {
  let component: VmsFlexComponent;
  let fixture: ComponentFixture<VmsFlexComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [VmsFlexComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(VmsFlexComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
