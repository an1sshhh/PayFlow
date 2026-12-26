import { ComponentFixture, TestBed } from '@angular/core/testing';

import { SelfLedgerComponent } from './self-ledger.component';

describe('SelfLedgerComponent', () => {
  let component: SelfLedgerComponent;
  let fixture: ComponentFixture<SelfLedgerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SelfLedgerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SelfLedgerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
