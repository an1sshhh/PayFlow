import { ComponentFixture, TestBed } from '@angular/core/testing';

import { WebAnalyticsViewComponent } from './web-analytics-view.component';

describe('WebAnalyticsViewComponent', () => {
  let component: WebAnalyticsViewComponent;
  let fixture: ComponentFixture<WebAnalyticsViewComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [WebAnalyticsViewComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(WebAnalyticsViewComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
