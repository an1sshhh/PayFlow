import { ComponentFixture, TestBed } from '@angular/core/testing';

import { ViewSettelementComponent } from './view-settelement.component';

describe('ViewSettelementComponent', () => {
  let component: ViewSettelementComponent;
  let fixture: ComponentFixture<ViewSettelementComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViewSettelementComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ViewSettelementComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
