import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ShowValidationSmsComponent } from './show-validation-sms.component';

describe('ShowValidationSmsComponent', () => {
  let component: ShowValidationSmsComponent;
  let fixture: ComponentFixture<ShowValidationSmsComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ShowValidationSmsComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ShowValidationSmsComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
