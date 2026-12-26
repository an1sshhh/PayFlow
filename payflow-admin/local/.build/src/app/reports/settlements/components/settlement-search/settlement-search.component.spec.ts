import { ComponentFixture, TestBed } from '@angular/core/testing';

import { SettlementSearchComponent } from './settlement-search.component';

describe('SettlementSearchComponent', () => {
  let component: SettlementSearchComponent;
  let fixture: ComponentFixture<SettlementSearchComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SettlementSearchComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(SettlementSearchComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
