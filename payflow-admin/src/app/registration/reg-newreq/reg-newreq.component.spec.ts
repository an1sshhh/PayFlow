import { ComponentFixture, TestBed } from '@angular/core/testing';

import { RegNewreqComponent } from './reg-newreq.component';

describe('RegNewreqComponent', () => {
  let component: RegNewreqComponent;
  let fixture: ComponentFixture<RegNewreqComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RegNewreqComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(RegNewreqComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
