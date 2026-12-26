import { ComponentFixture, TestBed } from '@angular/core/testing';

import { RegApproveComponent } from './reg-approve.component';

describe('RegApproveComponent', () => {
  let component: RegApproveComponent;
  let fixture: ComponentFixture<RegApproveComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RegApproveComponent]
    })
    .compileComponents();

    fixture = TestBed.createComponent(RegApproveComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('resetFilters', () => {
    it('should not call filterdata when no filters or search have been applied', () => {
      spyOn(component, 'filterdata');

      component.resetFilters();

      expect(component.filterdata).not.toHaveBeenCalled();
    });

    it('should call filterdata and clear filters when a search value was applied', () => {
      spyOn(component, 'filterdata');
      component.filtermodel.search = 'test';

      component.resetFilters();

      expect(component.filterdata).toHaveBeenCalled();
      expect(component.filtermodel.search).toBe('');
    });

    it('should call filterdata and clear filters when a status filter was applied', () => {
      spyOn(component, 'filterdata');
      component.filters.status = 'APPROVED';

      component.resetFilters();

      expect(component.filterdata).toHaveBeenCalled();
      expect(component.filters.status).toBe('');
    });

    it('should call filterdata when the page has been changed from the first page', () => {
      spyOn(component, 'filterdata');
      component.filtermodel.page = 2;

      component.resetFilters();

      expect(component.filterdata).toHaveBeenCalled();
      expect(component.filtermodel.page).toBe(0);
    });
  });
});
