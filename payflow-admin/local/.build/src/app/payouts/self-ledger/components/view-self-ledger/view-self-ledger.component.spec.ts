import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ViewSelfLedgerComponent } from './view-self-ledger.component';

describe('ViewSelfLedgerComponent', () => {
  let component: ViewSelfLedgerComponent;
  let fixture: ComponentFixture<ViewSelfLedgerComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViewSelfLedgerComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ViewSelfLedgerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
