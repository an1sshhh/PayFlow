import { ComponentFixture, TestBed } from '@angular/core/testing';
import { of } from 'rxjs';

import { ActivityListComponent } from './activity-list.component';
import { ApiService } from '../shared/services/api.service';

describe('ActivityListComponent', () => {
  let component: ActivityListComponent;
  let fixture: ComponentFixture<ActivityListComponent>;
  let apiSpy: jasmine.Spy;

  beforeEach(async () => {
    // Stub the API call so no real HTTP happens; return an empty filter response
    // shaped like the server payload the component consumes (items + pagination).
    const emptyResponse: any = {
      items: [],
      status: [],
      pagination: { currentPage: 1, totalPages: 0, totalItems: 0 }
    };
    apiSpy = spyOn(ApiService.prototype, 'post').and.returnValue(of(emptyResponse));

    await TestBed.configureTestingModule({
      imports: [ActivityListComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(ActivityListComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  // Regression: the /base/filter backend computes skip as (page-1)*pagesize and
  // coerces any falsy page to 1, so it expects 1-based pages. Sending 0-based
  // pages made page 2 re-fetch page 1's records and shifted every page after.
  it('sends 1-based page numbers to the /base/filter backend', () => {
    component.initdone = true;
    component.onPageChange({ page: 3, pageSize: 10 });

    const sentBody = apiSpy.calls.mostRecent().args[1];
    expect(sentBody.page).toBe(3);
    expect(sentBody.pagesize).toBe(10);
    expect(component.paginator.page).toBe(3);
    expect(component.paginator.pageSize).toBe(10);
  });

  it('resets to page 1 when searching', () => {
    component.initdone = true;
    component.onPageChange({ page: 5, pageSize: 10 });
    apiSpy.calls.reset();

    component.search();

    const sentBody = apiSpy.calls.mostRecent().args[1];
    expect(sentBody.page).toBe(1);
  });
});
