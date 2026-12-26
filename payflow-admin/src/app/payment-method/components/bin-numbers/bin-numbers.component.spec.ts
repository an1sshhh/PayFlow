import { ComponentFixture, TestBed } from '@angular/core/testing';

import { BinNumbersComponent } from './bin-numbers.component';

describe('BinNumbersComponent', () => {
  let component: BinNumbersComponent;
  let fixture: ComponentFixture<BinNumbersComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [BinNumbersComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(BinNumbersComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
