import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ViewLoadMoneyComponent } from './view-load-money.component';

describe('ViewLoadMoneyComponent', () => {
  let component: ViewLoadMoneyComponent;
  let fixture: ComponentFixture<ViewLoadMoneyComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViewLoadMoneyComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ViewLoadMoneyComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
