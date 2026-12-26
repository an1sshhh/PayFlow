import { ComponentFixture, TestBed } from '@angular/core/testing';

import { RefundSmsComponent } from './refund-sms.component';

describe('RefundSmsComponent', () => {
  let component: RefundSmsComponent;
  let fixture: ComponentFixture<RefundSmsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RefundSmsComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(RefundSmsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
