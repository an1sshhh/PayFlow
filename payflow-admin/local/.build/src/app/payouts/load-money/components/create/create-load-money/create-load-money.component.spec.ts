import { ComponentFixture, TestBed } from '@angular/core/testing';

import { CreateLoadMoneyComponent } from './create-load-money.component';

describe('CreateLoadMoneyComponent', () => {
  let component: CreateLoadMoneyComponent;
  let fixture: ComponentFixture<CreateLoadMoneyComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CreateLoadMoneyComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(CreateLoadMoneyComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
