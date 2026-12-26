import { ComponentFixture, TestBed } from '@angular/core/testing';

import { RegApproveModalComponent } from './reg-approve-modal.component';

describe('RegApproveModalComponent', () => {
  let component: RegApproveModalComponent;
  let fixture: ComponentFixture<RegApproveModalComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RegApproveModalComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(RegApproveModalComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
