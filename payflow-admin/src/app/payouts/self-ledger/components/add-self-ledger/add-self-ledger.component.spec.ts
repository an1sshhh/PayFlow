import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AddSelfLedgerComponent } from './add-self-ledger.component';

describe('AddSelfLedgerComponent', () => {
  let component: AddSelfLedgerComponent;
  let fixture: ComponentFixture<AddSelfLedgerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AddSelfLedgerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(AddSelfLedgerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
