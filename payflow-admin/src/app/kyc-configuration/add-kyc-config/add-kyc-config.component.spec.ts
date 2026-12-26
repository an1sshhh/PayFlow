import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AddKycConfigComponent } from './add-kyc-config.component';

describe('AddKycConfigComponent', () => {
  let component: AddKycConfigComponent;
  let fixture: ComponentFixture<AddKycConfigComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AddKycConfigComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(AddKycConfigComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
